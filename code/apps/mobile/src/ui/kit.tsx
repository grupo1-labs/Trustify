import { MaterialIcons } from '@expo/vector-icons'
import type { ComponentProps, ReactNode } from 'react'
import { useState } from 'react'
import {
  ActivityIndicator,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { explainError } from '../core/errors.ts'

// Small design system: high-contrast light theme for use outdoors.

export const colors = {
  bg: '#F3F5F7',
  card: '#FFFFFF',
  text: '#0F1419',
  muted: '#56616C',
  border: '#D9DFE5',
  primary: '#0B5CAD',
  primaryPressed: '#084784',
  ok: '#17753A',
  okBg: '#E4F4EA',
  warn: '#8A5A00',
  warnBg: '#FFF3D1',
  bad: '#B42318',
  badBg: '#FDE9E7',
  info: '#0B5CAD',
  infoBg: '#E3EEF9',
  mock: '#6B21A8',
  mockBg: '#F2E8FD',
}

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24 }

export const mono = { fontFamily: 'monospace' } as const

export function Screen({
  children,
  refreshing,
  onRefresh,
  scroll = true,
}: {
  children: ReactNode
  refreshing?: boolean
  onRefresh?: () => void
  scroll?: boolean
}) {
  if (!scroll)
    return (
      <SafeAreaView edges={['bottom']} style={styles.screen}>
        {children}
      </SafeAreaView>
    )
  return (
    <SafeAreaView edges={['bottom']} style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={onRefresh ? <RefreshControl refreshing={refreshing ?? false} onRefresh={onRefresh} /> : undefined}
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  )
}

export function Card({
  children,
  title,
  right,
  tone,
  style,
}: {
  children?: ReactNode
  title?: string
  right?: ReactNode
  tone?: Tone
  style?: StyleProp<ViewStyle>
}) {
  const toneStyle = tone ? { backgroundColor: TONES[tone].bg, borderColor: TONES[tone].fg } : null
  return (
    <View style={[styles.card, toneStyle, style]}>
      {title !== undefined || right !== undefined ? (
        <View style={styles.cardHeader}>
          {title !== undefined ? <Text style={styles.cardTitle}>{title}</Text> : <View />}
          {right}
        </View>
      ) : null}
      {children}
    </View>
  )
}

export function T({
  children,
  muted,
  small,
  bold,
  style,
  selectable,
}: {
  children: ReactNode
  muted?: boolean
  small?: boolean
  bold?: boolean
  style?: StyleProp<TextStyle>
  selectable?: boolean
}) {
  return (
    <Text selectable={selectable} style={[styles.text, muted && styles.muted, small && styles.small, bold && styles.bold, style]}>
      {children}
    </Text>
  )
}

export function Heading({ children }: { children: ReactNode }) {
  return <Text style={styles.heading}>{children}</Text>
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'mock' | 'neutral'

const TONES: Record<Tone, { fg: string; bg: string }> = {
  ok: { fg: colors.ok, bg: colors.okBg },
  warn: { fg: colors.warn, bg: colors.warnBg },
  bad: { fg: colors.bad, bg: colors.badBg },
  info: { fg: colors.info, bg: colors.infoBg },
  mock: { fg: colors.mock, bg: colors.mockBg },
  neutral: { fg: colors.muted, bg: '#EDF0F3' },
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  return (
    <View style={[styles.badge, { backgroundColor: TONES[tone].bg }]}>
      <Text style={[styles.badgeText, { color: TONES[tone].fg }]}>{label}</Text>
    </View>
  )
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  busy,
  disabled,
  style,
}: {
  label: string
  onPress: () => void
  kind?: 'primary' | 'secondary' | 'danger' | 'mock'
  busy?: boolean
  disabled?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const inactive = disabled === true || busy === true
  const palette = {
    primary: { bg: colors.primary, fg: '#FFFFFF', border: colors.primary },
    secondary: { bg: colors.card, fg: colors.primary, border: colors.primary },
    danger: { bg: colors.card, fg: colors.bad, border: colors.bad },
    mock: { bg: colors.mockBg, fg: colors.mock, border: colors.mock },
  }[kind]
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: busy === true }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: palette.bg, borderColor: palette.border },
        pressed && { opacity: 0.8 },
        inactive && { opacity: 0.5 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={palette.fg} /> : <Text style={[styles.buttonText, { color: palette.fg }]}>{label}</Text>}
    </Pressable>
  )
}

export function Row({ label, value, mono: isMono, tone }: { label: string; value: ReactNode; mono?: boolean; tone?: Tone }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text selectable style={[styles.rowValue, isMono && mono, tone && { color: TONES[tone].fg }]}>
          {value}
        </Text>
      ) : (
        <View style={styles.rowValueBox}>{value}</View>
      )}
    </View>
  )
}

/** One named check: what was verified, and the evidence for it. 'info' marks a fact this phone did not check. */
export function CheckRow({ passed, label, detail }: { passed: boolean | null | 'info'; label: string; detail?: string }) {
  const mark = passed === 'info' ? '•' : passed === null ? '…' : passed ? '✓' : '✗'
  const color = passed === null || passed === 'info' ? colors.muted : passed ? colors.ok : colors.bad
  return (
    <View style={styles.check}>
      <Text style={[styles.checkMark, { color }]}>{mark}</Text>
      <View style={{ flex: 1 }}>
        <Text style={styles.text}>{label}</Text>
        {detail ? (
          <Text style={[styles.small, styles.muted, mono]} selectable>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

type IconName = ComponentProps<typeof MaterialIcons>['name']

const NOTICE_ICONS: Record<Tone, IconName> = {
  ok: 'check-circle-outline',
  warn: 'warning-amber',
  bad: 'error-outline',
  info: 'info-outline',
  mock: 'science',
  neutral: 'info-outline',
}

/** A message inside the page: an icon in the tone's colour, then the title and the text in the text colour. */
export function Notice({ tone, title, children, icon }: { tone: Tone; title?: string; children?: ReactNode; icon?: IconName }) {
  return (
    <View style={[styles.notice, { backgroundColor: TONES[tone].bg, borderColor: `${TONES[tone].fg}33` }]}>
      <MaterialIcons name={icon ?? NOTICE_ICONS[tone]} size={20} color={TONES[tone].fg} style={styles.noticeIcon} />
      <View style={styles.noticeBody}>
        {title ? <Text style={styles.noticeTitle}>{title}</Text> : null}
        {typeof children === 'string' ? <Text style={styles.noticeText}>{children}</Text> : children}
      </View>
    </View>
  )
}

/**
 * An error in words, with the technical text under "Details". `stale`: the screen still shows its last data,
 * so a failed refresh is one quiet line instead of a red box.
 */
export function ErrorNotice({ error, stale = false }: { error: string | null; stale?: boolean }) {
  const [open, setOpen] = useState(false)
  if (error === null) return null
  const explained = explainError(error)
  const detail = explained.detail ?? (stale ? explained.body : null)
  if (stale) {
    return (
      <Pressable onPress={() => setOpen(!open)} style={styles.stale} accessibilityRole="button" accessibilityHint="Shows the details">
        <MaterialIcons name="cloud-off" size={16} color={colors.muted} />
        <View style={styles.noticeBody}>
          <Text style={[styles.small, styles.muted]}>{explained.title}. Showing the last data; pull down to refresh.</Text>
          {open && detail !== null ? (
            <Text selectable style={[styles.small, styles.muted, mono]}>
              {detail}
            </Text>
          ) : null}
        </View>
      </Pressable>
    )
  }
  return (
    <Notice tone="bad" title={explained.title}>
      {explained.body !== null ? <Text style={styles.noticeText}>{explained.body}</Text> : null}
      {explained.detail !== null ? (
        <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" hitSlop={8}>
          <Text style={styles.detailToggle}>{open ? 'Hide details' : 'Details'}</Text>
        </Pressable>
      ) : null}
      {open && explained.detail !== null ? (
        <Text selectable style={[styles.small, styles.muted, mono]}>
          {explained.detail}
        </Text>
      ) : null}
    </Notice>
  )
}

export function Loading({ label }: { label?: string }) {
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={colors.primary} />
      {label ? <Text style={[styles.text, styles.muted]}>{label}</Text> : null}
    </View>
  )
}

export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  multiline,
  keyboardType,
}: {
  label: string
  value: string
  onChangeText: (text: string) => void
  placeholder?: string
  multiline?: boolean
  keyboardType?: 'default' | 'decimal-pad' | 'number-pad'
}) {
  return (
    <View style={{ gap: space.xs }}>
      <Text style={[styles.small, styles.bold]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="#8A949E"
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.input, multiline && { minHeight: 72, textAlignVertical: 'top' }]}
      />
    </View>
  )
}

export function Choice<V extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: V; label: string }[]
  value: V | null
  onChange: (value: V) => void
}) {
  return (
    <View style={styles.choice}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={[styles.choiceItem, selected && styles.choiceSelected]}
          >
            <Text style={[styles.small, selected ? { color: '#FFFFFF', fontWeight: '600' } : { color: colors.text }]}>{option.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

export function Stepper({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (value: number) => void }) {
  return (
    <View style={styles.stepper}>
      <Pressable
        accessibilityLabel="Less"
        disabled={value <= min}
        onPress={() => onChange(value - 1)}
        style={[styles.stepButton, value <= min && { opacity: 0.4 }]}
      >
        <Text style={styles.stepText}>−</Text>
      </Pressable>
      <Text style={styles.stepValue}>{value}</Text>
      <Pressable
        accessibilityLabel="More"
        disabled={value >= max}
        onPress={() => onChange(value + 1)}
        style={[styles.stepButton, value >= max && { opacity: 0.4 }]}
      >
        <Text style={styles.stepText}>+</Text>
      </Pressable>
    </View>
  )
}

export function ExternalLink({ url, label }: { url: string | null; label: string }) {
  if (url === null)
    return (
      <T small muted>
        {label}
      </T>
    )
  return (
    <Text accessibilityRole="link" style={[styles.small, styles.link]} onPress={() => void Linking.openURL(url)}>
      {label} ↗
    </Text>
  )
}

/** Runs an async action with a busy flag and an error message. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run<R>(action: () => Promise<R>, describe: (e: unknown) => string): Promise<R | undefined> {
    setBusy(true)
    setError(null)
    try {
      return await action()
    } catch (e) {
      setError(describe(e))
      return undefined
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.l, gap: space.m, paddingBottom: 48 },
  card: { backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: space.l, gap: space.s },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.s },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text, flexShrink: 1 },
  heading: { fontSize: 22, fontWeight: '700', color: colors.text },
  text: { fontSize: 15, color: colors.text, lineHeight: 21 },
  muted: { color: colors.muted },
  small: { fontSize: 13, lineHeight: 18 },
  bold: { fontWeight: '700' },
  link: { color: colors.primary, textDecorationLine: 'underline' },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { fontSize: 12, fontWeight: '700', letterSpacing: 0.3 },
  button: { minHeight: 48, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.l },
  buttonText: { fontSize: 16, fontWeight: '700' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.m, paddingVertical: 3 },
  rowLabel: { fontSize: 14, color: colors.muted, flexShrink: 0 },
  rowValue: { fontSize: 14, color: colors.text, flexShrink: 1, textAlign: 'right' },
  rowValueBox: { flexShrink: 1, alignItems: 'flex-end' },
  check: { flexDirection: 'row', gap: space.s, paddingVertical: 4 },
  checkMark: { fontSize: 18, fontWeight: '800', width: 20, textAlign: 'center' },
  notice: { flexDirection: 'row', gap: space.s, borderWidth: 1, borderRadius: 12, padding: space.m },
  noticeIcon: { marginTop: 1 },
  noticeBody: { flex: 1, gap: space.xs },
  noticeTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  noticeText: { fontSize: 14, lineHeight: 20, color: colors.text },
  detailToggle: { fontSize: 13, fontWeight: '600', color: colors.primary, paddingTop: 2 },
  stale: { flexDirection: 'row', gap: space.s, alignItems: 'flex-start', paddingHorizontal: space.xs, paddingVertical: space.xs },
  loading: { flexDirection: 'row', gap: space.s, alignItems: 'center', padding: space.m },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: space.m,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.text,
    backgroundColor: '#FFFFFF',
  },
  choice: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  choiceItem: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#FFFFFF' },
  choiceSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  stepButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 22, color: colors.primary, fontWeight: '700' },
  stepValue: { fontSize: 20, fontWeight: '700', minWidth: 32, textAlign: 'center', color: colors.text },
})
