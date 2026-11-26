import { NONCE_ROTATION_MS, REASON_CLASSES, encodeQr, packageName } from '@poa/protocol'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import type { Hex } from 'viem'
import { describeError, type Context, type Nonce, type Status } from '../../core/api-client.ts'
import { txUrl } from '../../core/config.ts'
import {
  buildDecision,
  buildSenderPosition,
  countsMatch,
  evidenceIdsFor,
  expectationsFor,
  readSessionQr,
  sendPresence,
  signReviewedRecord,
  submitSignature,
  uploadPhoto,
  uuidV4,
  type ReasonClass,
} from '../../core/flows.ts'
import { LOCATION_LABELS, OUTCOME_LABELS, PROXIMITY_LABELS, REASON_LABELS, formatEth, formatTime, shortHex } from '../../core/format.ts'
import { reviewManifest, type Review } from '../../core/review.ts'
import { WALLET_ANSWER_TIMEOUT_S } from '../../core/wallet-errors.ts'
import { STAGE_TITLES, sessionStage, type EvidencePurpose, type LocalEvidence, type LocalSession, type Stage } from '../../core/session-state.ts'
import { hashFile } from '../../platform/files.ts'
import { currentLocation, startLocation, stopLocation, useLocationSnapshot } from '../../platform/location.ts'
import { api, config, getDeviceKey, getWallet, mock as mockControls } from '../../state/services.ts'
import { getState, updateSession, useAppState } from '../../state/store.ts'
import { usePoll, useNow } from '../../ui/hooks.ts'
import {
  Badge,
  Button,
  Card,
  CheckRow,
  Choice,
  ErrorNotice,
  ExternalLink,
  Field,
  Loading,
  Notice,
  Row,
  Screen,
  Stepper,
  T,
  colors,
  space,
  useAction,
} from '../../ui/kit.tsx'
import { PhotoCaptureModal, PhotoList } from '../../ui/photo.tsx'
import { QrCode, QrScanner } from '../../ui/qr.tsx'

const ROLE_LABELS = { SENDER: 'You send', RECEIVER: 'You receive', REPORTER: 'You report' } as const

const STAGES_BY_ROLE: Record<LocalSession['role'], Stage[]> = {
  SENDER: ['presence', 'wait-decision', 'position', 'review', 'wait-signatures', 'done'],
  RECEIVER: ['presence', 'decide', 'wait-position', 'review', 'wait-signatures', 'done'],
  REPORTER: ['decide', 'review', 'wait-signatures', 'done'],
}

const REASONS = REASON_CLASSES.map((value) => ({ value, label: REASON_LABELS[value] }))

// ─── Photos: capture, hash at once, sign the metadata with the device key, upload.
// The camera lives at screen level: a stage change during a capture does not close it.

function useEvidence(sessionId: string) {
  const patch = (evidenceId: string, change: Partial<LocalEvidence>) =>
    updateSession(sessionId, (s) => ({ evidence: s.evidence.map((e) => (e.evidenceId === evidenceId ? { ...e, ...change } : e)) }))

  async function upload(entry: LocalEvidence) {
    patch(entry.evidenceId, { error: null })
    try {
      const session = getState().sessions[sessionId]
      if (session === undefined) throw new Error('Unknown session.')
      const key = await getDeviceKey()
      const { receipt } = await uploadPhoto(api, key, session, entry, entry.evidenceId, entry.location ?? null)
      patch(entry.evidenceId, { receipt, error: null })
    } catch (error) {
      patch(entry.evidenceId, { error: describeError(error) })
    }
  }

  async function capture(photo: { uri: string; capturedAt: number }, purpose: EvidencePurpose) {
    const location = currentLocation()
    const hashed = await hashFile(photo.uri)
    const entry: LocalEvidence = {
      evidenceId: uuidV4(),
      uri: photo.uri,
      capturedAt: photo.capturedAt,
      purpose,
      location,
      receipt: null,
      error: null,
      ...hashed,
    }
    updateSession(sessionId, (s) => ({ evidence: [...s.evidence, entry] }))
    await upload(entry)
  }

  function retry(evidenceId: string) {
    const entry = getState().sessions[sessionId]?.evidence.find((e) => e.evidenceId === evidenceId)
    if (entry !== undefined) void upload(entry)
  }

  return { capture, retry }
}

const CameraContext = createContext<(purpose: EvidencePurpose) => void>(() => {})

function EvidenceCard({
  session,
  purpose,
  title,
  hint,
  locked,
}: {
  session: LocalSession
  purpose: EvidencePurpose
  title: string
  hint: string
  locked?: boolean
}) {
  const openCamera = useContext(CameraContext)
  const { retry } = useEvidence(session.sessionId)
  return (
    <Card title={title} right={<Badge label={`${session.evidence.filter((e) => e.receipt !== null).length} stored`} />}>
      <T small muted>
        {hint}
      </T>
      <PhotoList evidence={session.evidence} onRetry={retry} />
      {locked ? null : <Button label="Take a photo" kind="secondary" onPress={() => openCamera(purpose)} />}
    </Card>
  )
}

// ─── Presence: mutual QR with rotating nonces, and location.

function LocationLine() {
  const { status, reading } = useLocationSnapshot()
  const location = currentLocation()
  if (status === 'denied')
    return (
      <T small muted>
        Location permission denied. The handover continues with the mutual QR scan.
      </T>
    )
  if (location !== null) {
    return (
      <T small muted>
        Location: ±{location.accuracyM} m, source {location.source}
        {location.mocked ? ', marked as MOCK by Android' : ''}.
      </T>
    )
  }
  if (status === 'searching' || (status === 'ok' && reading === null))
    return (
      <T small muted>
        Searching the location…
      </T>
    )
  return (
    <T small muted>
      No usable location. The handover continues with the mutual QR scan.
    </T>
  )
}

function ProximityCard({ status }: { status: Status }) {
  const level = status.proximity?.level ?? 'PL0'
  return (
    <Card title="Proximity" right={<Badge label={level} tone={level === 'PL2' || level === 'PL3' ? 'ok' : 'warn'} />}>
      <T small>{PROXIMITY_LABELS[level]}</T>
      {status.proximity !== null ? (
        <T small muted>
          {LOCATION_LABELS[status.proximity.locationStatus]}
        </T>
      ) : null}
      <LocationLine />
      <T small muted>
        The API requires PL2 before the count.
      </T>
    </Card>
  )
}

function PresenceStep({ session, status, onChange }: { session: LocalSession; status: Status; onChange: () => void }) {
  const offset = useAppState((s) => s.serverOffsetMs)
  const [nonce, setNonce] = useState<Nonce | null>(null)
  const [nonceError, setNonceError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad' | 'info'; text: string } | null>(null)
  const own = useRef<Hex[]>([])
  const sending = useRef(false)
  const now = useNow(500)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const next = await api.getNonce(session.sessionId)
        if (!active) return
        own.current = [...own.current.slice(-4), next.nonce]
        setNonce(next)
        setNonceError(null)
      } catch (error) {
        if (active) setNonceError(describeError(error))
      }
    }
    void load()
    const timer = setInterval(() => void load(), NONCE_ROTATION_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [session.sessionId])

  const remainingMs = nonce === null ? 0 : nonce.expiresAt - (now + offset)
  useEffect(() => {
    // An expired code on screen is useless: fetch the current one at once.
    if (nonce !== null && remainingMs <= 0) {
      void api.getNonce(session.sessionId).then(
        (next) => {
          own.current = [...own.current.slice(-4), next.nonce]
          setNonce(next)
        },
        () => {},
      )
    }
  }, [remainingMs <= 0, nonce, session.sessionId])

  async function scanned(text: string) {
    if (sending.current) return
    const read = readSessionQr(text, session.sessionId, own.current)
    if ('problem' in read) {
      setMessage({ tone: 'bad', text: read.problem })
      return
    }
    sending.current = true
    setMessage({ tone: 'info', text: 'Code read. Sending the signed scan…' })
    try {
      const key = await getDeviceKey()
      const result = await sendPresence(api, key, {
        sessionId: session.sessionId,
        scannerRole: session.role === 'SENDER' ? 'SENDER' : 'RECEIVER',
        nonce: read.nonce,
        location: currentLocation(),
        scannedAt: Date.now(),
      })
      updateSession(session.sessionId, { scannedPeer: true })
      setScanning(false)
      setMessage({ tone: 'ok', text: `Scan accepted. Proximity ${result.level}; location ${result.locationStatus.toLowerCase()}.` })
      onChange()
    } catch (error) {
      setMessage({ tone: 'bad', text: describeError(error) })
    } finally {
      sending.current = false
    }
  }

  const seconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const mock = mockControls
  return (
    <>
      <Card title="Show this code to the other phone" right={<Badge label={`${seconds} s`} tone={seconds > 5 ? 'ok' : 'warn'} />}>
        {nonce !== null ? <QrCode value={encodeQr(session.sessionId, nonce.nonce)} /> : <Loading label="Loading the code" />}
        <T small muted>
          The code changes every 10 seconds and expires after 15 seconds. It holds no personal data.
        </T>
        <ErrorNotice error={nonceError} />
      </Card>
      <Card title="Scan the other phone" right={session.scannedPeer ? <Badge label="Done" tone="ok" /> : undefined}>
        {session.scannedPeer && !scanning ? <T small>You scanned the other phone.</T> : null}
        {scanning ? <QrScanner onScan={(text) => void scanned(text)} height={260} /> : null}
        <Button
          label={scanning ? 'Close the scanner' : session.scannedPeer ? 'Scan again' : 'Open the scanner'}
          kind="secondary"
          onPress={() => setScanning(!scanning)}
        />
        {mock !== null ? (
          <Button
            label="Simulate: read the code of the other phone (mock)"
            kind="mock"
            onPress={() => {
              void mock
                .peerQrText(session.sessionId)
                .then((text) => (text === null ? setMessage({ tone: 'bad', text: 'No simulated phone in this session.' }) : scanned(text)))
            }}
          />
        ) : null}
        {message !== null ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      </Card>
      <ProximityCard status={status} />
    </>
  )
}

// ─── Receiver count and decision; incident report.

function CountStep({ session, context, onDone }: { session: LocalSession; context: Context; onDone: () => void }) {
  const report = session.role === 'REPORTER'
  const [counts, setCounts] = useState<Record<string, number>>(() => Object.fromEntries(context.contents.map((c) => [c.itemId, c.declaredQuantity])))
  const matches = countsMatch(context.contents, counts)
  const [mode, setMode] = useState<'ACCEPT' | 'ACCEPT_WITH_EXCEPTION' | 'REJECT'>('ACCEPT')
  const [reason, setReason] = useState<ReasonClass>(report ? 'DAMAGED' : 'MISSING')
  const [description, setDescription] = useState('')
  const [notTaken, setNotTaken] = useState<Hex[]>([])
  const [affected, setAffected] = useState('')
  const { busy, error, run } = useAction()
  const effective = report ? 'REPORT_INCIDENT' : !matches && mode === 'ACCEPT' ? 'ACCEPT_WITH_EXCEPTION' : mode
  const photos = evidenceIdsFor(session, ['HANDOVER', 'EXCEPTION', 'REJECTION', 'INCIDENT'])
  const needsProblem = effective !== 'ACCEPT'
  const ready = !needsProblem || (photos.length > 0 && description.trim() !== '')

  async function submit() {
    await run(async () => {
      const affectedSeq = affected.trim() === '' ? null : Number(affected.trim())
      if (affectedSeq !== null && (!Number.isInteger(affectedSeq) || affectedSeq < 1)) throw new Error('The link number must be a whole number from 1.')
      const decision =
        effective === 'ACCEPT'
          ? buildDecision(context.contents, { decision: 'ACCEPT' })
          : effective === 'REJECT'
            ? buildDecision(context.contents, { decision: 'REJECT', reasonClass: reason, description, evidenceIds: photos })
            : buildDecision(context.contents, { decision: effective, counts, reasonClass: reason, description, notTaken, evidenceIds: photos, affectedSeq })
      await api.postDecision(session.sessionId, decision)
      updateSession(session.sessionId, { decision })
      onDone()
    }, describeError)
  }

  return (
    <>
      <EvidenceCard
        session={session}
        purpose={report ? 'INCIDENT' : 'HANDOVER'}
        title="Photos"
        hint="Take photos of the package and its label with this app. They are hashed on this phone at once and signed with the device key."
      />
      <Card title={report ? 'Quantities you still hold' : 'Count the items'}>
        {context.contents.map((item) => (
          <View key={item.itemId} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s }}>
            <View style={{ flex: 1 }}>
              <T>{item.description}</T>
              <T small muted>
                Baseline: {item.declaredQuantity}
              </T>
            </View>
            <Stepper
              value={counts[item.itemId] ?? 0}
              min={0}
              max={item.declaredQuantity}
              onChange={(value) => setCounts({ ...counts, [item.itemId]: value })}
            />
          </View>
        ))}
        {!report ? (
          matches ? (
            <Badge label="Counts match the baseline" tone="ok" />
          ) : (
            <Badge label="Counts differ from the baseline: record an exception" tone="warn" />
          )
        ) : null}
      </Card>
      {!report ? (
        <Card title="Decision">
          <Choice
            options={[
              { value: 'ACCEPT', label: 'Accept' },
              { value: 'ACCEPT_WITH_EXCEPTION', label: 'Accept with exception' },
              { value: 'REJECT', label: 'Reject' },
            ]}
            value={effective as 'ACCEPT' | 'ACCEPT_WITH_EXCEPTION' | 'REJECT'}
            onChange={setMode}
          />
          <T small muted>
            {effective === 'ACCEPT'
              ? 'Custody moves to you with the full baseline.'
              : effective === 'ACCEPT_WITH_EXCEPTION'
                ? 'Custody moves to you with the counted quantities. The sender answers the exception; the money of the sender’s leg freezes until the arbiter decides. The package keeps moving.'
                : 'Custody stays with the sender. Use it only when continuing is worse than stopping.'}
          </T>
        </Card>
      ) : null}
      {needsProblem ? (
        <Card title={report ? 'Incident' : effective === 'REJECT' ? 'Reason for the rejection' : 'Exception'}>
          <Choice options={REASONS} value={reason} onChange={setReason} />
          <Field
            label="What happened"
            value={description}
            onChangeText={setDescription}
            placeholder={report ? 'One box was crushed during transport.' : 'One food box is missing at handover.'}
            multiline
          />
          {effective === 'ACCEPT_WITH_EXCEPTION' ? (
            <View style={{ gap: space.xs }}>
              <T small bold>
                Items you refuse (they stay with the sender)
              </T>
              {context.contents.map((item) => {
                const selected = notTaken.includes(item.itemId)
                return (
                  <Pressable key={item.itemId} onPress={() => setNotTaken(selected ? notTaken.filter((id) => id !== item.itemId) : [...notTaken, item.itemId])}>
                    <T small>
                      {selected ? '☑' : '☐'} {item.description}
                    </T>
                  </Pressable>
                )
              })}
            </View>
          ) : null}
          {report ? (
            <Field label="Earlier link that caused it (optional)" value={affected} onChangeText={setAffected} placeholder="2" keyboardType="number-pad" />
          ) : null}
          {photos.length === 0 ? (
            <T small style={{ color: colors.bad }}>
              Take at least one photo of the problem.
            </T>
          ) : null}
        </Card>
      ) : null}
      <Button
        label={
          report
            ? 'Send the incident report'
            : effective === 'ACCEPT'
              ? 'Accept all items'
              : effective === 'REJECT'
                ? 'Reject the handover'
                : 'Accept with exception'
        }
        kind={effective === 'REJECT' ? 'danger' : 'primary'}
        onPress={() => void submit()}
        busy={busy}
        disabled={!ready}
      />
      <ErrorNotice error={error} />
    </>
  )
}

function ExceptionSummary({ context }: { context: Context }) {
  const decision = context.decision
  if (decision === null || decision.exception === null) return null
  const received = new Map(decision.received.map((r) => [r.itemId, r.quantity]))
  return (
    <Card title="Exception recorded by the receiver" tone="warn">
      <Row label="Reason" value={REASON_LABELS[decision.exception.reasonClass]} />
      <T>{decision.exception.description}</T>
      {context.contents.map((item) => (
        <Row
          key={item.itemId}
          label={item.description}
          value={`${received.get(item.itemId) ?? item.declaredQuantity} of ${item.declaredQuantity}`}
          tone={received.get(item.itemId) !== item.declaredQuantity ? 'bad' : undefined}
        />
      ))}
      {decision.exception.notTaken.length > 0 ? <T small>Refused items stay with you: {decision.exception.notTaken.length}.</T> : null}
      <T small muted>
        Receiver photos: {decision.exception.evidenceIds.length}.
      </T>
    </Card>
  )
}

function PositionStep({ session, context, onDone }: { session: LocalSession; context: Context; onDone: () => void }) {
  const [position, setPosition] = useState<'ACKNOWLEDGED' | 'CONTESTED'>('CONTESTED')
  const [statement, setStatement] = useState('')
  const { busy, error, run } = useAction()

  async function submit() {
    await run(async () => {
      const senderPosition = buildSenderPosition(position, statement, evidenceIdsFor(session, ['POSITION']))
      await api.postSenderPosition(session.sessionId, senderPosition)
      updateSession(session.sessionId, { senderPosition })
      onDone()
    }, describeError)
  }

  return (
    <>
      <ExceptionSummary context={context} />
      <Card title="Your position">
        <Choice
          options={[
            { value: 'ACKNOWLEDGED', label: 'I acknowledge it' },
            { value: 'CONTESTED', label: 'I contest it' },
          ]}
          value={position}
          onChange={setPosition}
        />
        <Field label="Statement" value={statement} onChangeText={setStatement} placeholder="Five boxes were loaded at the warehouse." multiline />
        <T small muted>
          The package moves on with the counted quantities either way. The money of your leg freezes; the arbiter decides with the evidence of your intake and
          of this handover. A timely report counts in your favour.
        </T>
      </Card>
      <EvidenceCard session={session} purpose="POSITION" title="Your evidence (optional)" hint="Photos that support your position." />
      <Button label="Send my position" onPress={() => void submit()} busy={busy} disabled={statement.trim() === ''} />
      <ErrorNotice error={error} />
    </>
  )
}

// ─── Review and signature.

function ReviewStep({ session, onDone }: { session: LocalSession; onDone: () => void }) {
  const auth = useAppState((s) => s.auth)
  const target = useAppState((s) => s.target)
  const [review, setReview] = useState<Review | null>(null)
  const [viewedAt, setViewedAt] = useState(0)
  const load = useAction()
  const sign = useAction()

  async function fetchReview() {
    await load.run(async () => {
      if (auth === null || target === null) throw new Error('Sign in first.')
      const raw = await api.getManifestRaw(session.sessionId)
      const fresh = getState().sessions[session.sessionId] ?? session
      setReview(await reviewManifest(raw, expectationsFor(fresh, auth.address, target), Date.now()))
      setViewedAt(Date.now())
    }, describeError)
  }

  useEffect(() => {
    void fetchReview()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.sessionId])

  async function signAndSend() {
    await sign.run(async () => {
      if (review === null || review.response === null || !review.ok) throw new Error('The review failed: this phone does not sign.')
      const key = await getDeviceKey()
      const current = getState().sessions[session.sessionId] ?? session
      let pending = current.pendingSignature
      if (pending === null || pending.digest !== review.response.digest) {
        const wallet = await getWallet()
        pending = await signReviewedRecord(wallet.signer, key, review, viewedAt, Date.now)
        updateSession(session.sessionId, { pendingSignature: pending, outcome: review.summary?.outcome, completedJobId: review.summary?.completedJobId })
      }
      await submitSignature(api, current, key, pending)
      updateSession(session.sessionId, { signatureSent: true })
      onDone()
    }, describeError)
  }

  if (review === null) return load.error !== null ? <ErrorNotice error={load.error} /> : <Loading label="Loading the manifest and recomputing its hashes" />
  const summary = review.summary
  const passed = review.checks.filter((c) => c.passed).length
  const pendingSaved = session.pendingSignature !== null && review.response !== null && session.pendingSignature.digest === review.response.digest

  return (
    <>
      {summary !== null ? (
        <Card title="What you sign" right={<Badge label={OUTCOME_LABELS[summary.outcome]} tone={summary.outcome === 'ACCEPTED' ? 'ok' : 'warn'} />}>
          <Row label="Package" value={packageName(summary.packageId)} />
          <Row label="Package id" value={shortHex(summary.packageId)} mono />
          <Row label="Link" value={`#${summary.seq} · ${summary.kind.replace('_', ' ').toLowerCase()}`} />
          <Row label="From" value={summary.from === auth?.address ? 'You' : shortHex(summary.from)} mono />
          <Row label="To" value={summary.to === auth?.address ? 'You' : shortHex(summary.to)} mono />
          {summary.items.map((item) => (
            <Row
              key={item.itemId}
              label={item.description}
              value={item.received === item.declared ? `${item.declared}` : `${item.received} of ${item.declared}`}
              tone={item.received !== item.declared ? 'bad' : undefined}
            />
          ))}
          {summary.exception !== null ? (
            <Row label="Exception" value={`${REASON_LABELS[summary.exception.reasonClass]}: ${summary.exception.description}`} />
          ) : null}
          {summary.senderPosition !== null ? (
            <Row label="Sender position" value={`${summary.senderPosition.position.toLowerCase()}: ${summary.senderPosition.statement}`} />
          ) : null}
          {summary.rejection !== null ? (
            <Row label="Rejection" value={`${REASON_LABELS[summary.rejection.reasonClass]}: ${summary.rejection.description}`} />
          ) : null}
          <Row
            label="Proximity"
            value={`${summary.proximity.level} · location ${summary.proximity.locationStatus.toLowerCase()}${summary.proximity.distanceM !== null ? ` · ${summary.proximity.distanceM} m` : ''}`}
          />
          <Row label="Evidence files" value={String(summary.evidenceCount)} />
          <Row label="Record deadline" value={formatTime(summary.deadlineSec * 1000)} />
          {review.response !== null ? <Row label="Manifest hash" value={shortHex(review.response.manifestHash, 10, 8)} mono /> : null}
          {review.response !== null ? <Row label="Digest (new head)" value={shortHex(review.response.digest, 10, 8)} mono /> : null}
        </Card>
      ) : null}
      <Card title={`Checks on this phone: ${passed} of ${review.checks.length}`}>
        {review.checks.map((c) => (
          <CheckRow key={c.id} passed={c.passed} label={c.label} detail={c.detail} />
        ))}
      </Card>
      {review.ok ? (
        <>
          <T small muted>
            {config.mockWallet
              ? 'The test key signs the TransferRecord (EIP-712). Then the device key signs its digest.'
              : `MetaMask shows the TransferRecord. Its manifestHash starts with ${review.response?.manifestHash.slice(0, 10)}. Confirm within ${WALLET_ANSWER_TIMEOUT_S} seconds, then come back to this app. The device key then signs the digest.`}
          </T>
          <Button
            label={pendingSaved ? 'Send the signature again' : config.mockWallet ? 'Sign with the test key' : 'Sign in MetaMask'}
            onPress={() => void signAndSend()}
            busy={sign.busy}
          />
        </>
      ) : (
        <Notice tone="bad" title="This phone refuses to sign">
          The manifest does not match what this phone can recompute, or it does not record what this phone declared. Nothing was signed.
        </Notice>
      )}
      <ErrorNotice error={sign.error} />
      <Button label="Load the manifest again" kind="secondary" onPress={() => void fetchReview()} busy={load.busy} />
    </>
  )
}

// ─── Chain confirmation and result.

function WaitChainStep({ session, status }: { session: LocalSession; status: Status }) {
  const required = session.kind === 'INCIDENT_REPORT' ? ['REPORTER'] : status.decision === 'REJECT' ? ['RECEIVER'] : ['SENDER', 'RECEIVER']
  return (
    <Card title="Signatures and chain">
      {required.map((role) => (
        <CheckRow key={role} passed={status.signedBy.includes(role as 'SENDER') ? true : null} label={`${role.toLowerCase()} signature`} />
      ))}
      <CheckRow passed={status.state === 'SUBMITTED' ? true : null} label="Notary co-signature and transaction sent" />
      {status.txHash !== null ? (
        <ExternalLink url={config.mockApi ? null : txUrl(config, status.txHash)} label={`Transaction ${shortHex(status.txHash)}`} />
      ) : null}
      {session.role === 'SENDER' && status.decision === 'REJECT' ? (
        <Notice tone="warn">The receiver rejected the handover. Custody stays with you.</Notice>
      ) : null}
      <T small muted>
        {config.mockApi ? 'The simulated chain confirms after a few seconds.' : 'A Sepolia block takes about 12 seconds.'}
      </T>
    </Card>
  )
}

function DoneStep({ session, status }: { session: LocalSession; status: Status }) {
  const me = useAppState((s) => s.auth?.address)
  const { data } = usePoll(
    async () => (session.completedJobId ? ((await api.listJobs({ mine: 'true' })).jobs.find((j) => j.jobId === session.completedJobId) ?? null) : null),
    null,
    [session.completedJobId],
  )
  return (
    <>
      <Card title="Recorded on-chain" tone="ok">
        <T>
          {session.outcome !== undefined ? `${OUTCOME_LABELS[session.outcome]}. ` : ''}
          {session.kind === 'INCIDENT_REPORT'
            ? 'The incident is now a link of the package chain. Custody stays with you. The contract flags your leg: its money freezes at your next handover.'
            : session.outcome === 'REJECTED'
              ? 'The rejection is now a link of the package chain. Custody stays with the sender.'
              : session.role === 'RECEIVER'
                ? 'You are now the custodian of the package.'
                : 'The record is now a link of the package chain. Custody moved to the receiver.'}
        </T>
        {status.txHash !== null ? (
          <ExternalLink
            url={config.mockApi ? null : txUrl(config, status.txHash)}
            label={`Transaction ${shortHex(status.txHash)}${config.mockApi ? ' (simulated)' : ''}`}
          />
        ) : null}
      </Card>
      {data != null && data.taker === me ? (
        <Card title="Your leg" tone={data.state === 'COMPLETED' ? 'ok' : 'warn'}>
          <Row label="State" value={data.state} />
          {data.state === 'COMPLETED' ? (
            <Row label="Paid in this transaction" value={`${formatEth(BigInt(data.rewardWei ?? '0') + BigInt(data.requiredStakeWei))} (bid + stake)`} />
          ) : null}
          {data.state === 'DISPUTED' ? <Row label="Frozen until the arbiter decides" value={formatEth(data.frozenWei)} tone="bad" /> : null}
        </Card>
      ) : null}
      <Button label="Package history" onPress={() => router.push(`/package/${session.packageId}`)} />
      <Button label="Back to my custody" kind="secondary" onPress={() => router.navigate('/custody')} />
    </>
  )
}

// ─── Screen

export default function SessionScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>()
  const session = useAppState((s) => s.sessions[sessionId])
  const auth = useAppState((s) => s.auth)
  const [camera, setCamera] = useState<EvidencePurpose | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const { capture } = useEvidence(sessionId)
  // A finished session does not change any more: stop polling it.
  const status = usePoll(() => api.getSession(sessionId), session?.finalState == null ? 2_500 : null, [sessionId])
  const context = usePoll(() => api.getSessionContext(sessionId), null, [sessionId, status.data?.state, status.data?.decision])

  useEffect(() => {
    void startLocation()
    return () => stopLocation()
  }, [])

  useEffect(() => {
    const data = status.data
    if (data === null || session === undefined) return
    const finalState = data.state === 'CONFIRMED' || data.state === 'FAILED' || data.state === 'EXPIRED' ? data.state : null
    if (finalState !== session.finalState || data.txHash !== session.txHash) updateSession(sessionId, { finalState, txHash: data.txHash })
  }, [status.data, session, sessionId])

  useEffect(() => {
    // The sender signs over the exception it was shown: keep it for the review.
    const decision = context.data?.decision ?? null
    if (session?.role === 'SENDER' && decision !== null && session.seenDecision === null) updateSession(sessionId, { seenDecision: decision })
  }, [context.data, session, sessionId])

  if (auth === null) return <Redirect href="/" />
  if (session === undefined) {
    return (
      <Screen>
        <Notice tone="bad" title="Unknown session">
          This phone has no record of this session. The in-app mock starts empty after a restart of the app.
        </Notice>
        <Button label="Back to my custody" onPress={() => router.replace('/custody')} />
      </Screen>
    )
  }
  if (status.data === null) return <Screen>{status.error !== null ? <ErrorNotice error={status.error} /> : <Loading label="Loading the session" />}</Screen>

  const refresh = () => {
    void status.refresh()
    void context.refresh()
  }
  const stage = sessionStage(session, status.data)
  const stages = STAGES_BY_ROLE[session.role]

  return (
    <CameraContext.Provider value={setCamera}>
      <Screen refreshing={status.loading} onRefresh={refresh}>
        <PhotoCaptureModal
          visible={camera !== null}
          onClose={() => setCamera(null)}
          onCaptured={(photo) => {
            const purpose = camera ?? 'HANDOVER'
            setCamera(null)
            setCaptureError(null)
            capture(photo, purpose).catch((e) => setCaptureError(describeError(e)))
          }}
        />
        <ErrorNotice error={captureError} />
        <Card title={session.kind === 'INCIDENT_REPORT' ? 'Incident report' : 'Handover'} right={<Badge label={ROLE_LABELS[session.role]} tone="info" />}>
          <Row label="Package" value={`${packageName(session.packageId)} · ${shortHex(session.packageId)}`} />
          <Row label="Session state" value={status.data.state} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs }}>
            {stages.map((s, i) => (
              <Badge key={s} label={`${i + 1}. ${STAGE_TITLES[s]}`} tone={s === stage ? 'info' : stages.indexOf(stage) > i ? 'ok' : 'neutral'} />
            ))}
          </View>
        </Card>
        <ErrorNotice error={status.error} stale />

        {stage === 'presence' ? <PresenceStep session={session} status={status.data} onChange={refresh} /> : null}
        {stage === 'decide' ? (
          context.data !== null ? (
            <CountStep session={session} context={context.data} onDone={refresh} />
          ) : (
            <ContextLoading error={context.error} />
          )
        ) : null}
        {stage === 'wait-decision' ? (
          <>
            <EvidenceCard session={session} purpose="HANDOVER" title="Your photos" hint="Photograph the load and its label before the receiver decides." />
            <Notice tone="info" title="The receiver counts the items">
              The next step appears when the receiver decides.
            </Notice>
            <ProximityCard status={status.data} />
          </>
        ) : null}
        {stage === 'position' ? (
          context.data !== null ? (
            <PositionStep session={session} context={context.data} onDone={refresh} />
          ) : (
            <ContextLoading error={context.error} />
          )
        ) : null}
        {stage === 'wait-position' ? (
          <>
            {context.data !== null ? <ExceptionSummary context={context.data} /> : null}
            <Notice tone="info" title="The sender answers the exception">
              The sender acknowledges or contests it. Then both of you review and sign.
            </Notice>
          </>
        ) : null}
        {stage === 'preparing' ? <Loading label="The API stores the evidence and builds the manifest" /> : null}
        {stage === 'review' ? <ReviewStep session={session} onDone={refresh} /> : null}
        {stage === 'wait-signatures' ? <WaitChainStep session={session} status={status.data} /> : null}
        {stage === 'done' ? <DoneStep session={session} status={status.data} /> : null}
        {stage === 'failed' ? (
          <Notice tone="bad" title={`Session ${status.data.state.toLowerCase()}`}>
            {status.data.error?.message ??
              (status.data.state === 'EXPIRED' ? 'The challenge is valid for 10 minutes. Open a new session.' : 'The session failed.')}
          </Notice>
        ) : null}
      </Screen>
    </CameraContext.Provider>
  )
}

function ContextLoading({ error }: { error: string | null }) {
  return error !== null ? <ErrorNotice error={error} /> : <Loading label="Loading the session contents" />
}
