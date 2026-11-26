import { ZERO_HASH, packageName } from '@poa/protocol'
import { router } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import type { Hex } from 'viem'
import { describeError, type Timeline } from '../../core/api-client.ts'
import { openSession } from '../../core/flows.ts'
import { formatEth, formatTime, shortHex } from '../../core/format.ts'
import { deliveryStep, type DeliveryStepKind } from '../../core/beneficiary.ts'
import { warehouseStep, type WarehouseStepKind } from '../../core/ngo.ts'
import { api, getDeviceKey } from '../../state/services.ts'
import { rememberPackage, setState, useAppState } from '../../state/store.ts'
import { usePoll } from '../../ui/hooks.ts'
import { Badge, Button, Card, ErrorNotice, Field, Loading, Row, Screen, T, space, useAction, type Tone } from '../../ui/kit.tsx'
import { MockNotice } from '../../ui/mode.tsx'

const STEP: Record<WarehouseStepKind, { label: string; tone: Tone }> = {
  NO_AUCTION: { label: 'No auction yet', tone: 'neutral' },
  AUCTION_OPEN: { label: 'Auction open', tone: 'info' },
  AUCTION_CLOSING: { label: 'Auction closing', tone: 'info' },
  HAND_OVER: { label: 'Hand over now', tone: 'ok' },
  NO_WINNER: { label: 'No winner', tone: 'warn' },
}

const DELIVERY: Record<DeliveryStepKind, { label: string; tone: Tone }> = {
  AT_WAREHOUSE: { label: 'At the warehouse', tone: 'neutral' },
  IN_TRANSIT: { label: 'On the way', tone: 'info' },
  LAST_LEG: { label: 'Last leg: coming to you', tone: 'ok' },
  DELIVERED: { label: 'Delivered to you', tone: 'ok' },
  CLOSED: { label: 'Stopped', tone: 'warn' },
}

export default function CustodyScreen() {
  const me = useAppState((s) => s.auth?.address)
  const remembered = useAppState((s) => s.packages)
  const warehouse = useAppState((s) => s.auctions?.warehousePackages)
  const addressed = useAppState((s) => s.auctions?.beneficiaryPackages)
  const orgId = useAppState((s) => s.auth?.orgId ?? null)
  const sessions = useAppState((s) => s.sessions)
  const [packageText, setPackageText] = useState('')
  const incident = useAction()

  const { data, error, loading, refresh } = usePoll(
    async () => {
      const [{ jobs }, board] = await Promise.all([api.listJobs({ mine: 'true' }), api.listJobs({})])
      // The warehouse holds packages without a job of its own: the packages of every listed auction are candidates too.
      const candidates = [
        ...new Set([
          ...jobs.filter((j) => j.state === 'IN_PROGRESS').map((j) => j.packageId),
          ...board.jobs.map((j) => j.packageId),
          ...remembered,
          ...(warehouse ?? []),
        ]),
      ]
      const timelines = await Promise.all(candidates.map((id) => api.getPackage(id).catch(() => null)))
      const held = timelines.filter((t): t is Timeline => t !== null && t.custodian === me && t.state === 'IN_CUSTODY')
      // Packages addressed to this account as their beneficiary, wherever they are now.
      const forMe = (await Promise.all((addressed ?? []).map((id) => api.getPackage(id).catch(() => null)))).filter((t): t is Timeline => t !== null)
      return { jobs, board: board.jobs, held, forMe }
    },
    15_000,
    [remembered.join(), (warehouse ?? []).join(), (addressed ?? []).join(), me],
  )
  const nowSec = Math.floor(Date.now() / 1000)
  // Packages that never left this account: the warehouse hands each one over to the winner of leg 1.
  const inWarehouse = (data?.held ?? []).filter((p) => p.seq === 0)
  const carried = (data?.held ?? []).filter((p) => p.seq > 0)

  const active = Object.values(sessions)
    .filter((s) => s.finalState === null)
    .sort((a, b) => b.openedAt - a.openedAt)
  const incoming = (data?.jobs ?? []).filter((j) => j.state === 'AWARDED')

  async function reportIncident(packageId: Hex) {
    const session = await incident.run(async () => {
      const key = await getDeviceKey()
      return openSession(api, { packageId, kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH, deviceId: key.deviceId }, Date.now())
    }, describeError)
    if (session !== undefined) {
      setState((s) => ({ sessions: { ...s.sessions, [session.sessionId]: session } }))
      router.push(`/session/${session.sessionId}`)
    }
  }

  return (
    <Screen refreshing={loading} onRefresh={() => void refresh()}>
      <MockNotice />
      {active.length > 0 ? (
        <Card title="Sessions in progress">
          {active.map((s) => (
            <View key={s.sessionId} style={{ gap: space.xs }}>
              <T small>
                {s.kind === 'INCIDENT_REPORT' ? 'Incident report' : s.role === 'SENDER' ? 'Handover (you send)' : 'Handover (you receive)'} · package{' '}
                {packageName(s.packageId)}
              </T>
              <Button label="Continue" kind="secondary" onPress={() => router.push(`/session/${s.sessionId}`)} />
            </View>
          ))}
        </Card>
      ) : null}

      {inWarehouse.length > 0 ? (
        <Card title="In your warehouse" right={<Badge label={String(inWarehouse.length)} />}>
          <T small muted>
            Packages that have not left yet. Each one goes to the winner of the auction of its first leg. The NGO publishes auctions in the dashboard.
          </T>
          {inWarehouse.map((pkg) => {
            const step = warehouseStep(pkg.packageId, data?.board ?? [], nowSec)
            const job = step.job
            return (
              <View key={pkg.packageId} style={{ gap: space.s, paddingVertical: space.s }}>
                <View style={{ flexDirection: 'row', gap: space.s, flexWrap: 'wrap', alignItems: 'center' }}>
                  <T bold>{packageName(pkg.packageId)}</T>
                  <Badge label={STEP[step.kind].label} tone={STEP[step.kind].tone} />
                </View>
                {job !== null ? (
                  <T small>
                    Leg 1: {job.terms.origin} → {job.terms.destination}
                  </T>
                ) : null}
                <T small muted>
                  {step.kind === 'NO_AUCTION'
                    ? 'No auction for the first leg. Publish it in the NGO dashboard.'
                    : step.kind === 'AUCTION_OPEN'
                      ? `Carriers bid until ${formatTime((job?.biddingEndsSec ?? 0) * 1000)}. Best bid: ${job?.rewardWei === null ? 'none yet' : formatEth(job?.rewardWei)}. Nothing to do yet.`
                      : step.kind === 'AUCTION_CLOSING'
                        ? 'The bidding time has ended. The API closes the auction within a minute.'
                        : step.kind === 'HAND_OVER'
                          ? `Winner ${shortHex(job?.taker)} at ${formatEth(job?.rewardWei)}. Meet the carrier and hand the package over.`
                          : 'The auction ended without a winner. Publish it again in the NGO dashboard.'}
                </T>
                {step.kind === 'HAND_OVER' ? <Button label="Hand over to the winner" onPress={() => router.push(`/handover/${pkg.packageId}`)} /> : null}
                <Button label="History" kind="secondary" onPress={() => router.push(`/package/${pkg.packageId}`)} />
              </View>
            )
          })}
        </Card>
      ) : null}

      <Card title={inWarehouse.length > 0 ? 'Packages you carry' : 'Packages you hold'}>
        <ErrorNotice error={error} stale={data !== null} />
        <ErrorNotice error={incident.error} />
        {data === null && error === null ? <Loading label="Reading your jobs and packages" /> : null}
        {data !== null && carried.length === 0 ? (
          <T muted small>
            {inWarehouse.length > 0 ? 'You carry no package now.' : 'You hold no package now.'}
          </T>
        ) : null}
        {carried.map((pkg) => (
          <View key={pkg.packageId} style={{ gap: space.s, paddingVertical: space.s }}>
            <T bold>{packageName(pkg.packageId)}</T>
            <Row label="Package id" value={shortHex(pkg.packageId)} mono />
            <Row label="Links in the chain" value={String(pkg.seq)} />
            <Row label="Active job" value={pkg.activeJobId === ZERO_HASH ? 'None (NGO custody)' : shortHex(pkg.activeJobId)} mono />
            <View style={{ flexDirection: 'row', gap: space.s }}>
              <Button label="Hand over" onPress={() => router.push(`/handover/${pkg.packageId}`)} style={{ flex: 1 }} />
              <Button label="Report incident" kind="danger" busy={incident.busy} onPress={() => void reportIncident(pkg.packageId)} style={{ flex: 1 }} />
            </View>
            <Button label="History" kind="secondary" onPress={() => router.push(`/package/${pkg.packageId}`)} />
          </View>
        ))}
      </Card>

      {(data?.forMe.length ?? 0) > 0 ? (
        <Card title="Coming to you" right={<Badge label={String(data?.forMe.length)} />}>
          <T small muted>
            Packages with your wallet as their beneficiary. When the last carrier arrives, tap "Receive a package" below and scan its code.
          </T>
          {data?.forMe.map((pkg) => {
            const step = deliveryStep(pkg, data.board)
            const leg = step.leg
            return (
              <View key={pkg.packageId} style={{ gap: space.xs, paddingVertical: space.s }}>
                <View style={{ flexDirection: 'row', gap: space.s, flexWrap: 'wrap', alignItems: 'center' }}>
                  <T bold>{packageName(pkg.packageId)}</T>
                  <Badge label={DELIVERY[step.kind].label} tone={DELIVERY[step.kind].tone} />
                </View>
                <T small muted>
                  {step.kind === 'AT_WAREHOUSE'
                    ? `The NGO still holds it. Carriers bid for the ${step.legs === 1 ? 'only leg' : `${step.legs} legs`} of its route.`
                    : step.kind === 'IN_TRANSIT'
                      ? `Leg ${leg?.leg} of ${step.legs}: ${leg?.terms.origin} → ${leg?.terms.destination}, with ${shortHex(pkg.custodian)}.`
                      : step.kind === 'LAST_LEG'
                        ? `The carrier ${shortHex(pkg.custodian)} brings it to ${leg?.terms.destination ?? 'you'}. Check the items when it arrives, then sign.`
                        : step.kind === 'DELIVERED'
                          ? 'You signed for it. The record is on-chain.'
                          : `The package is ${pkg.state.replaceAll('_', ' ').toLowerCase()}. The NGO and the arbiter handle it.`}
                </T>
                <Button label="History" kind="secondary" onPress={() => router.push(`/package/${pkg.packageId}`)} />
              </View>
            )
          })}
        </Card>
      ) : null}

      <Card title="Packages to receive">
        {incoming.length === 0 && orgId !== null ? (
          <T muted small>
            No leg awarded to you is waiting for pickup. A leg appears here when its auction closes with your bid as the lowest.
          </T>
        ) : null}
        {incoming.map((job) => (
          <View key={job.jobId} style={{ gap: space.xs }}>
            <T bold>{packageName(job.packageId)}</T>
            <T small>
              {job.terms.origin} → {job.terms.destination}
            </T>
            <View style={{ flexDirection: 'row', gap: space.s }}>
              <Badge label={`Leg ${job.leg}`} />
              <Badge label={`Reward ${formatEth(job.rewardWei)}`} tone="ok" />
            </View>
          </View>
        ))}
        <Button label="Receive a package: scan the sender" onPress={() => router.push('/receive')} />
        <T small muted>
          {orgId === null ? 'Scan the code that the carrier shows when it arrives with your package.' : 'Beneficiaries also receive here: scan the code of the last carrier.'}
        </T>
      </Card>

      <Card title="Open a package by id">
        <T small muted>
          Type a package id to see its history. Packages registered with this account as their first custodian appear above by themselves.
        </T>
        <Field label="Package id" value={packageText} onChangeText={setPackageText} placeholder="0x…" />
        <Button
          label="Open"
          kind="secondary"
          disabled={!/^0x[0-9a-fA-F]{64}$/.test(packageText.trim())}
          onPress={() => {
            const id = packageText.trim().toLowerCase() as Hex
            rememberPackage(id)
            setPackageText('')
            router.push(`/package/${id}`)
          }}
        />
      </Card>
    </Screen>
  )
}
