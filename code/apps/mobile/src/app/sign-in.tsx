import { router } from 'expo-router'
import { useState } from 'react'
import { describeError } from '../core/api-client.ts'
import { resolveChainTarget, signIn } from '../core/flows.ts'
import { shortHex } from '../core/format.ts'
import { api, config, connect } from '../state/services.ts'
import { setState, useAppState } from '../state/store.ts'
import { Button, Card, Choice, ErrorNotice, Heading, Notice, Row, Screen, T, useAction } from '../ui/kit.tsx'
import { MockNotice } from '../ui/mode.tsx'

const PERSONAS = [
  { value: 'carrier', label: 'Carrier Y · holds a package' },
  { value: 'distributor', label: 'Distributor B · receives it' },
] as const

export default function SignInScreen() {
  const persona = useAppState((s) => s.mock.persona)
  const mock = useAppState((s) => s.mock)
  const { busy, error, run } = useAction()
  const [step, setStep] = useState<string | null>(null)

  async function start() {
    await run(async () => {
      setStep('Reading the chain and the contract from the API')
      // The simulated API uses the fixture contract: the configured address applies to the real API only.
      const target = await resolveChainTarget(api, config.mockApi ? { ...config, contract: null } : config, Date.now())
      setStep(config.mockWallet ? 'Loading the test key' : 'MetaMask 1 of 2: tap Connect in MetaMask, then come back to this app.')
      const wallet = await connect()
      setStep(config.mockWallet ? 'Signing the sign-in message' : 'MetaMask 2 of 2: tap Confirm in MetaMask within 60 seconds, then come back to this app.')
      const auth = await signIn(api, wallet.signer, { chainId: target.chainId, contract: target.contract }, Date.now)
      setState({
        auth: { token: auth.token, expiresAt: auth.expiresAt, address: auth.address, orgId: auth.orgId, roles: auth.roles },
        target: { chainId: target.chainId, contract: target.contract },
        serverOffsetMs: target.serverOffsetMs,
      })
      router.replace('/')
    }, describeError)
    setStep(null)
  }

  return (
    <Screen>
      <Heading>Custody you can check</Heading>
      <T muted>
        Every handover of an aid package is signed by sender, receiver and notary, and recorded on{' '}
        {config.chainId === 11_155_111 ? 'Ethereum Sepolia' : `chain ${config.chainId}`}.
      </T>
      <MockNotice />
      {config.mockApi ? (
        <Card title="Mock persona">
          <T small muted>
            {config.mockServer
              ? 'Who you are in the shared mock world. Use Carrier Y on one phone and Distributor B on the other.'
              : 'Who you are in the simulated world. The other party of each handover is simulated.'}
          </T>
          <Choice options={PERSONAS} value={persona} onChange={(value) => setState({ mock: { ...mock, persona: value } })} />
        </Card>
      ) : null}
      <Card title="Sign in">
        <T small>1. {config.mockWallet ? 'The app uses a public test key (simulated wallet).' : 'MetaMask connects to the app on the right network.'}</T>
        <T small>2. You sign a sign-in message. It is not a transaction and costs no gas.</T>
        <T small>3. Next, you enrol this phone once.</T>
        {config.mockWallet ? null : (
          <Notice tone="warn" title="Come back to this app after each MetaMask step">
            MetaMask opens twice: Connect, then Confirm. It does not return to this app by itself, and this app waits while it is in the background.
            After each step in MetaMask, return here with the app switcher. If MetaMask asks for your fingerprint, finish it first: leaving earlier
            rejects the request.
          </Notice>
        )}
        <Button label={config.mockWallet ? 'Sign in with the test key' : 'Connect MetaMask and sign in'} onPress={() => void start()} busy={busy} />
        {step !== null ? <Notice tone="info">{step}</Notice> : null}
        <ErrorNotice error={error} />
      </Card>
      <Card title="Connection">
        <Row label="API" value={config.mockServer ? `Mock server ${config.apiUrl}` : config.mockApi ? 'Simulated in the app' : config.apiUrl} />
        <Row label="Chain id" value={String(config.chainId)} />
        <Row label="Contract" value={config.contract === null ? 'From GET /health' : shortHex(config.contract)} mono />
        <Row label="Wallet" value={config.mockWallet ? 'Test key (simulated)' : 'MetaMask Mobile'} />
      </Card>
    </Screen>
  )
}
