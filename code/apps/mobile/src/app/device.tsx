import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { describeError } from '../core/api-client.ts'
import { enrolDevice } from '../core/flows.ts'
import { shortHex } from '../core/format.ts'
import { deviceContext } from '../platform/device-context.ts'
import { api, config, getDeviceKey, getWallet } from '../state/services.ts'
import { setState, signOut, useAppState } from '../state/store.ts'
import { Button, Card, ErrorNotice, Heading, Notice, Row, Screen, T, useAction } from '../ui/kit.tsx'

export default function DeviceScreen() {
  const auth = useAppState((s) => s.auth)
  const target = useAppState((s) => s.target)
  const rejected = useAppState((s) => s.deviceRejected)
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [publicKey, setPublicKey] = useState<string | null>(null)
  const { busy, error, run } = useAction()

  useEffect(() => {
    void getDeviceKey().then((key) => {
      setDeviceId(key.deviceId)
      setPublicKey(key.publicKey)
    })
  }, [])

  async function enrol() {
    await run(async () => {
      if (auth === null || target === null) throw new Error('Sign in first.')
      const [wallet, key, context] = await Promise.all([getWallet(), getDeviceKey(), deviceContext()])
      const id = await enrolDevice(api, wallet.signer, key, target, context, Date.now())
      setState({ device: { deviceId: id, participant: auth.address }, deviceRejected: false })
      router.replace('/')
    }, describeError)
  }

  return (
    <Screen>
      <Heading>Enrol this phone</Heading>
      {rejected ? (
        <Notice tone="warn" title="Sign the certificate again">
          The API does not know the certificate of this phone, so it refused the last request. This happens after the API gets a new database. Sign a new
          certificate, then scan or open the handover again.
        </Notice>
      ) : null}
      <T muted>This phone has its own P-256 device key. It signs your photos, your QR scans and your approvals, so they can be traced to this installation.</T>
      <Card title="Device key">
        <Row label="Device id" value={shortHex(deviceId, 10, 8)} mono />
        <Row label="Public key" value={shortHex(publicKey, 10, 8)} mono />
        <Row label="Storage" value="expo-secure-store (Android Keystore)" />
        <Row label="Key Attestation" value="Not in this version" tone="warn" />
      </Card>
      <Card title="Certificate">
        <T small>
          {config.mockWallet ? 'The test key' : 'MetaMask'} signs a DeviceCertificate (EIP-712): your account {shortHex(auth?.address)}, this public key, the
          platform and the time. The API and any verifier can check it later.
        </T>
        {config.mockWallet ? null : (
          <T small bold>
            After Confirm in MetaMask (and your fingerprint, if it asks), come back to this app: it waits while MetaMask is open.
          </T>
        )}
        <Button
          label={config.mockWallet ? 'Sign the certificate with the test key' : 'Sign the certificate in MetaMask'}
          onPress={() => void enrol()}
          busy={busy}
        />
        <ErrorNotice error={error} />
      </Card>
      <Button
        label="Sign out"
        kind="secondary"
        onPress={() => {
          signOut()
          router.replace('/')
        }}
      />
    </Screen>
  )
}
