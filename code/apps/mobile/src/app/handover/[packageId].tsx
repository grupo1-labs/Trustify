import { ZERO_HASH, packageName } from '@poa/protocol'
import { router, useLocalSearchParams } from 'expo-router'
import { View } from 'react-native'
import type { Hex } from 'viem'
import { describeError } from '../../core/api-client.ts'
import { isFinalDelivery } from '../../core/beneficiary.ts'
import { openSession } from '../../core/flows.ts'
import { formatEth, shortHex } from '../../core/format.ts'
import { api, getChain, getDeviceKey } from '../../state/services.ts'
import { rememberPackage, setState, useAppState } from '../../state/store.ts'
import { usePoll } from '../../ui/hooks.ts'
import { Badge, Button, Card, ErrorNotice, Loading, Notice, Row, Screen, T, space, useAction } from '../../ui/kit.tsx'

export default function HandoverScreen() {
  const { packageId } = useLocalSearchParams<{ packageId: Hex }>()
  const me = useAppState((s) => s.auth?.address)
  const { busy, error, run } = useAction()
  const { data, error: loadError } = usePoll(
    async () => {
      const [timeline, { jobs }, onChain] = await Promise.all([
        api.getPackage(packageId),
        api.listJobs({ packageId }),
        getChain()
          .getPackage(packageId)
          .catch(() => null),
      ])
      return { timeline, jobs, next: jobs.filter((j) => j.state === 'AWARDED'), beneficiary: onChain?.beneficiary ?? null }
    },
    null,
    [packageId],
  )

  async function start(toJobId: Hex) {
    const session = await run(async () => {
      const key = await getDeviceKey()
      return openSession(api, { packageId, kind: 'HANDOVER', toJobId, deviceId: key.deviceId }, Date.now())
    }, describeError)
    if (session !== undefined) {
      rememberPackage(packageId)
      setState((s) => ({ sessions: { ...s.sessions, [session.sessionId]: session } }))
      router.replace(`/session/${session.sessionId}`)
    }
  }

  if (data === null) return <Screen>{loadError !== null ? <ErrorNotice error={loadError} /> : <Loading label="Loading the package" />}</Screen>
  const { timeline, next, jobs, beneficiary } = data
  const final = isFinalDelivery(timeline, jobs)

  return (
    <Screen>
      <Card title={packageName(timeline.packageId)}>
        <Row label="Id" value={shortHex(timeline.packageId)} mono />
        <Row label="Custodian" value={timeline.custodian === me ? 'You' : shortHex(timeline.custodian)} mono />
        <Row label="Links" value={String(timeline.seq)} />
        <Row label="Beneficiary" value={beneficiary === null ? '—' : beneficiary === me ? 'You' : shortHex(beneficiary)} mono />
      </Card>
      {timeline.custodian !== me ? (
        <Notice tone="warn" title="You do not hold this package">
          Only the current custodian opens a handover.
        </Notice>
      ) : null}
      <T muted small>
        Choose who receives the package. The contract accepts only the winner of the next leg, or the beneficiary.
      </T>
      {next.map((job) => (
        <Card key={job.jobId} title={`Leg ${job.leg}: ${job.terms.origin} → ${job.terms.destination}`}>
          <View style={{ flexDirection: 'row', gap: space.s }}>
            <Badge label="Awarded" tone="ok" />
            <Badge label={`Winner ${shortHex(job.taker)}`} />
          </View>
          <Row label="Winning bid" value={formatEth(job.rewardWei)} />
          <Button label="Hand over to this winner" onPress={() => void start(job.jobId)} busy={busy} />
        </Card>
      ))}
      {final ? (
        <Card title="Final delivery">
          <T small>
            Your leg is the last one. The receiver is the beneficiary{beneficiary === null ? '' : `, wallet ${shortHex(beneficiary)}`}: only that wallet can sign. No
            new job starts.
          </T>
          <Button label="Hand over to the beneficiary" onPress={() => void start(ZERO_HASH)} busy={busy} />
        </Card>
      ) : next.length === 0 ? (
        <Notice tone="info" title="The next leg has no winner yet">
          The package goes to the winner of the next leg. When its auction closes, the winner appears here.
        </Notice>
      ) : null}
      <ErrorNotice error={error} />
    </Screen>
  )
}
