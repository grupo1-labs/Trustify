import { fileHash } from '@poa/protocol'
import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable } from 'react-native'
import { addressUrl } from '../../core/config.ts'
import { shortHex } from '../../core/format.ts'
import { hashFile, readBytes } from '../../platform/files.ts'
import { config, disconnect, getDeviceKey } from '../../state/services.ts'
import { setState, signOut, useAppState } from '../../state/store.ts'
import { Badge, Button, Card, Choice, ExternalLink, Notice, Row, Screen, T } from '../../ui/kit.tsx'
import { MockNotice } from '../../ui/mode.tsx'

type Measure = { bytes: number; nativeMs: number; jsMs: number; same: boolean }

export default function AccountScreen() {
  const auth = useAppState((s) => s.auth)
  const target = useAppState((s) => s.target)
  const device = useAppState((s) => s.device)
  const mock = useAppState((s) => s.mock)
  const sessions = useAppState((s) => s.sessions)
  const [publicKey, setPublicKey] = useState<string | null>(null)
  const [measure, setMeasure] = useState<Measure | string | null>(null)

  useEffect(() => {
    void getDeviceKey().then((key) => setPublicKey(key.publicKey))
  }, [])

  const lastPhoto = Object.values(sessions)
    .flatMap((s) => s.evidence)
    .sort((a, b) => b.capturedAt - a.capturedAt)[0]

  async function measureHash() {
    if (lastPhoto === undefined) return
    setMeasure('Measuring…')
    try {
      const native = await hashFile(lastPhoto.uri)
      const bytes = await readBytes(lastPhoto.uri)
      const start = Date.now()
      const js = fileHash(bytes)
      setMeasure({ bytes: bytes.length, nativeMs: native.hashMs, jsMs: Date.now() - start, same: js === native.sha256 && js === lastPhoto.sha256 })
    } catch (e) {
      setMeasure(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <Screen>
      <MockNotice />
      <Card title="Account">
        <Row label="Address" value={shortHex(auth?.address, 10, 8)} mono />
        {auth !== null ? <ExternalLink url={config.mockApi ? null : addressUrl(config, auth.address)} label="Open in the block explorer" /> : null}
        <Row label="Organization" value={auth?.orgId ? shortHex(auth.orgId) : 'None'} mono />
        <Row label="Roles" value={auth?.roles.join(', ') || '—'} />
        <Row label="Wallet" value={config.mockWallet ? 'Test key (simulated)' : 'MetaMask Mobile'} />
      </Card>
      <Card title="Network">
        <Row label="API" value={config.mockServer ? `Mock server ${config.apiUrl}` : config.mockApi ? 'Simulated in the app' : config.apiUrl} />
        <Row label="Chain id" value={String(target?.chainId ?? config.chainId)} />
        <Row label="Contract" value={shortHex(target?.contract, 10, 8)} mono />
        <Row label="RPC" value={config.mockApi ? 'Not used (simulated contract)' : (config.rpcUrl ?? '—')} />
      </Card>
      <Card title="Device">
        <Row label="Device id" value={shortHex(device?.deviceId, 10, 8)} mono />
        <Row label="Public key" value={shortHex(publicKey, 10, 8)} mono />
        <Row label="Certificate for" value={shortHex(device?.participant)} mono />
        <Row label="Key type" value="P-256 software key" />
      </Card>
      <Card title="SHA-256 on this phone">
        <T small muted>
          Evidence is hashed natively (expo-crypto). This measures the native hash against the JavaScript hash of the protocol library on your last photo, and
          checks that both give the same digest.
        </T>
        <Button
          label={lastPhoto === undefined ? 'Take a photo in a session first' : 'Measure on the last photo'}
          kind="secondary"
          disabled={lastPhoto === undefined}
          onPress={() => void measureHash()}
        />
        {typeof measure === 'string' ? <T small>{measure}</T> : null}
        {measure !== null && typeof measure === 'object' ? (
          <>
            <Row label="File size" value={`${(measure.bytes / 1024).toFixed(0)} KB`} />
            <Row label="Native (expo-crypto)" value={`${measure.nativeMs} ms`} />
            <Row label="JavaScript (Hermes)" value={`${measure.jsMs} ms`} />
            <Row label="Same digest" value={measure.same ? 'Yes' : 'No'} tone={measure.same ? 'ok' : 'bad'} />
          </>
        ) : null}
      </Card>
      {config.mockApi ? (
        <Card title="Mock controls" right={<Badge label="SIMULATED" tone="mock" />}>
          <T small bold>
            Your persona (applies at the next sign-in)
          </T>
          <Choice
            options={[
              { value: 'carrier', label: 'Carrier Y' },
              { value: 'distributor', label: 'Distributor B' },
            ]}
            value={mock.persona}
            onChange={(persona) => setState({ mock: { ...mock, persona } })}
          />
          <T small bold>
            When you send: the simulated receiver
          </T>
          <Choice
            options={[
              { value: 'ACCEPT', label: 'Accepts all' },
              { value: 'ACCEPT_WITH_EXCEPTION', label: 'Counts one item less' },
            ]}
            value={mock.counterpartDecision}
            onChange={(counterpartDecision) => setState({ mock: { ...mock, counterpartDecision } })}
          />
          <T small bold>
            When you record an exception: the simulated sender
          </T>
          <Choice
            options={[
              { value: 'CONTESTED', label: 'Contests it' },
              { value: 'ACKNOWLEDGED', label: 'Acknowledges it' },
            ]}
            value={mock.counterpartPosition}
            onChange={(counterpartPosition) => setState({ mock: { ...mock, counterpartPosition } })}
          />
          <Pressable onPress={() => setState({ mock: { ...mock, tamperManifest: !mock.tamperManifest } })}>
            <T small bold>
              {mock.tamperManifest ? '☑' : '☐'} The API tampers with the next manifest
            </T>
          </Pressable>
          {mock.tamperManifest ? <Notice tone="bad">The simulated API changes a quantity after hashing. The review must refuse to sign.</Notice> : null}
        </Card>
      ) : null}
      <Button
        label="Sign out"
        kind="danger"
        onPress={() => {
          void disconnect()
          signOut()
          router.replace('/')
        }}
      />
    </Screen>
  )
}
