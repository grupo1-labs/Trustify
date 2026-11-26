import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRef, useState } from 'react'
import { Image, Modal, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { shortHex } from '../core/format.ts'
import type { LocalEvidence } from '../core/session-state.ts'
import { Button, Notice, T, colors, space } from './kit.tsx'

// In-app camera. There is no gallery picker anywhere in the app: evidence is captured in the session.

export function PhotoCaptureModal({
  visible,
  onClose,
  onCaptured,
}: {
  visible: boolean
  onClose: () => void
  onCaptured: (photo: { uri: string; capturedAt: number }) => void
}) {
  const [permission, requestPermission] = useCameraPermissions()
  const camera = useRef<CameraView>(null)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)

  async function take() {
    if (camera.current === null) return
    setBusy(true)
    try {
      const capturedAt = Date.now()
      const picture = await camera.current.takePictureAsync({ quality: 0.5, exif: false, shutterSound: true })
      onCaptured({ uri: picture.uri, capturedAt })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={photoStyles.modal}>
        {permission?.granted ? (
          <View style={photoStyles.preview}>
            <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" onCameraReady={() => setReady(true)} />
            <View style={photoStyles.hint}>
              <T small style={{ color: '#FFFFFF' }}>
                Photograph the package and its label. Do not photograph faces.
              </T>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, padding: space.l }}>
            <Notice tone="warn" title="Camera permission needed">
              <T>The app takes evidence photos with its own camera. It never uses the gallery.</T>
              <Button label="Allow the camera" onPress={() => void requestPermission()} />
            </Notice>
          </View>
        )}
        <View style={photoStyles.actions}>
          <Button label="Take photo" onPress={() => void take()} busy={busy} disabled={!permission?.granted || !ready} style={{ flex: 1 }} />
          <Button label="Close" kind="secondary" onPress={onClose} style={{ flex: 1 }} />
        </View>
      </SafeAreaView>
    </Modal>
  )
}

export function PhotoList({ evidence, onRetry }: { evidence: LocalEvidence[]; onRetry: (evidenceId: string) => void }) {
  if (evidence.length === 0)
    return (
      <T muted small>
        No photos yet.
      </T>
    )
  return (
    <View style={{ gap: space.s }}>
      {evidence.map((item) => (
        <View key={item.evidenceId} style={photoStyles.item}>
          <Image source={{ uri: item.uri }} style={photoStyles.thumb} />
          <View style={{ flex: 1, gap: 2 }}>
            <T small bold>
              {item.receipt !== null ? '✓ Stored by the API' : item.error !== null ? '✗ Not stored' : 'Uploading…'}
            </T>
            <T small muted>
              SHA-256 {shortHex(item.sha256, 8, 6)} · {(item.sizeBytes / 1024).toFixed(0)} KB
              {item.hashMs !== null ? ` · hashed on this phone in ${item.hashMs} ms` : ''}
            </T>
            {item.receipt !== null ? (
              <T small muted>
                Receipt: version {item.receipt.versionId}
              </T>
            ) : null}
            {item.error !== null ? (
              <>
                <T small style={{ color: colors.bad }}>
                  {item.error}
                </T>
                <Button label="Upload again" kind="secondary" onPress={() => onRetry(item.evidenceId)} />
              </>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  )
}

const photoStyles = StyleSheet.create({
  modal: { flex: 1, backgroundColor: '#000000' },
  preview: { flex: 1, justifyContent: 'flex-end' },
  hint: { backgroundColor: 'rgba(0,0,0,0.55)', padding: space.m },
  actions: { flexDirection: 'row', gap: space.m, padding: space.l, backgroundColor: '#000000' },
  item: { flexDirection: 'row', gap: space.m, alignItems: 'flex-start' },
  thumb: { width: 64, height: 64, borderRadius: 8, backgroundColor: colors.border },
})
