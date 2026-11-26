import { ZERO_ADDRESS, ZERO_HASH, packageName } from '@poa/protocol'
import { useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { View } from 'react-native'
import type { Hex } from 'viem'
import { txUrl } from '../../core/config.ts'
import { OUTCOME_LABELS, PROXIMITY_LABELS, REASON_LABELS, formatTime, shortHex } from '../../core/format.ts'
import { api, config, getChain } from '../../state/services.ts'
import { rememberPackage, useAppState } from '../../state/store.ts'
import { usePoll } from '../../ui/hooks.ts'
import { Badge, Card, CheckRow, ErrorNotice, ExternalLink, Loading, Row, Screen, T, space } from '../../ui/kit.tsx'

const OUTCOME_TONES = { ACCEPTED: 'ok', ACCEPTED_WITH_EXCEPTION: 'warn', REJECTED: 'bad', INCIDENT_REPORTED: 'warn' } as const

export default function PackageScreen() {
  const { packageId } = useLocalSearchParams<{ packageId: Hex }>()
  const me = useAppState((s) => s.auth?.address)
  const who = (address: string) => (address === me ? 'you' : address === ZERO_ADDRESS ? 'beneficiary without phone' : shortHex(address))
  const timeline = usePoll(() => api.getPackage(packageId), 15_000, [packageId])
  const onChain = usePoll(
    async () => {
      try {
        return { view: await getChain().getPackage(packageId), error: null }
      } catch (error) {
        return { view: null, error: error instanceof Error ? error.message : String(error) }
      }
    },
    30_000,
    [packageId],
  )

  useEffect(() => rememberPackage(packageId), [packageId])

  const data = timeline.data
  if (data === null) return <Screen>{timeline.error !== null ? <ErrorNotice error={timeline.error} /> : <Loading label="Loading the history" />}</Screen>

  const chainView = onChain.data?.view ?? null
  const headMatches = chainView !== null && chainView.head === data.head && chainView.seq === data.seq && chainView.custodian === data.custodian
  const source = config.mockApi ? 'the simulated contract' : `the contract through the RPC`

  return (
    <Screen refreshing={timeline.loading} onRefresh={() => void timeline.refresh()}>
      <Card title={packageName(data.packageId)} right={<Badge label={data.state.replaceAll('_', ' ')} tone={data.state === 'IN_CUSTODY' ? 'info' : 'ok'} />}>
        <Row label="Id" value={shortHex(data.packageId, 10, 8)} mono />
        <Row label="Custodian" value={who(data.custodian)} mono />
        <Row label="Links" value={String(data.seq)} />
        <Row label="Head" value={shortHex(data.head, 10, 8)} mono />
        <Row label="Contents root" value={shortHex(data.contentsRoot, 10, 8)} mono />
        <Row label="Active job" value={data.activeJobId === ZERO_HASH ? 'None' : shortHex(data.activeJobId)} mono />
      </Card>

      <Card title="What was checked">
        {onChain.data === null || onChain.data.error !== null ? (
          <CheckRow passed={null} label={`This phone could not read ${source}: the head is not checked`} detail={onChain.data?.error ?? 'reading…'} />
        ) : (
          <CheckRow
            passed={headMatches}
            label={`This phone read ${source}: head, position and custodian ${headMatches ? 'match' : 'do not match'} this history`}
            detail={chainView === null ? 'the contract does not know this package' : `on-chain head ${shortHex(chainView.head)} · seq ${chainView.seq}`}
          />
        )}
        <CheckRow
          passed="info"
          label="Checked by the contract, not by this phone: the sender, receiver and notary signatures, the single-use challenge, the position and the previous head of each link"
        />
        <CheckRow
          passed="info"
          label="Not checked on this phone: the manifests and the evidence files. The independent verifier checks them against the audit bundle."
        />
      </Card>

      {[...data.links].reverse().map((link) => (
        <Card key={link.seq} title={`Link #${link.seq}`} right={<Badge label={OUTCOME_LABELS[link.outcome]} tone={OUTCOME_TONES[link.outcome]} />}>
          <Row label="From → to" value={`${who(link.from)} → ${link.from === link.to ? 'same custodian' : who(link.to)}`} mono />
          <Row label="Job started" value={link.jobId === ZERO_HASH ? 'None' : shortHex(link.jobId)} mono />
          <View style={{ gap: space.xs }}>
            <Row label="Proximity" value={link.proximityLevel} />
            <T small muted>
              {PROXIMITY_LABELS[link.proximityLevel]}
            </T>
          </View>
          {link.exception !== null ? (
            <Row
              label="Exception"
              value={`${REASON_LABELS[link.exception.reasonClass]} · ${link.exception.received} of ${link.exception.declared} items`}
              tone="bad"
            />
          ) : null}
          <Row label="Recorded" value={formatTime(link.blockTimeSec * 1000)} />
          <Row label="Manifest hash" value={shortHex(link.manifestHash)} mono />
          <Row label="Evidence root" value={shortHex(link.evidenceRoot)} mono />
          <ExternalLink
            url={config.mockApi ? null : txUrl(config, link.txHash)}
            label={`Transaction ${shortHex(link.txHash)}${config.mockApi ? ' (simulated)' : ''}`}
          />
        </Card>
      ))}
      {data.links.length === 0 ? <T muted>No handover yet: the package is with its first custodian.</T> : null}
    </Screen>
  )
}
