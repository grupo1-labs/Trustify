import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import QRCode from 'qrcode'
import { useMemo, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import Svg, { Path, Rect } from 'react-native-svg'
import { Button, Notice, T, colors } from './kit.tsx'

// QR code shown by this phone, and the scanner that reads the other phone.

export function QrCode({ value, size = 240 }: { value: string; size?: number }) {
  const path = useMemo(() => {
    const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' })
    let d = ''
    // BitMatrix.get takes (row, column).
    for (let y = 0; y < modules.size; y += 1) {
      for (let x = 0; x < modules.size; x += 1) if (modules.get(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`
    }
    return { d, cells: modules.size + 8 }
  }, [value])
  return (
    <View accessibilityLabel="Session QR code" style={{ alignSelf: 'center', backgroundColor: '#FFFFFF', padding: 4 }}>
      <Svg width={size} height={size} viewBox={`0 0 ${path.cells} ${path.cells}`}>
        <Rect x={0} y={0} width={path.cells} height={path.cells} fill="#FFFFFF" />
        <Path d={path.d} fill="#000000" />
      </Svg>
    </View>
  )
}

export function QrScanner({ onScan, height = 280 }: { onScan: (text: string) => void; height?: number }) {
  const [permission, requestPermission] = useCameraPermissions()
  const last = useRef<{ text: string; at: number } | null>(null)

  if (permission === null) return <T muted>Checking camera permission…</T>
  if (!permission.granted) {
    return (
      <Notice tone="warn" title="Camera permission needed">
        <T>The camera reads the QR code of the other phone.</T>
        <Button label="Allow the camera" onPress={() => void requestPermission()} />
      </Notice>
    )
  }

  const handle = ({ data }: BarcodeScanningResult) => {
    const now = Date.now()
    // The camera reports the same code many times per second: pass each code once every 3 seconds.
    if (last.current !== null && last.current.text === data && now - last.current.at < 3_000) return
    last.current = { text: data, at: now }
    onScan(data)
  }

  return (
    <View style={[scannerStyles.frame, { height }]}>
      <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={handle} />
      <View pointerEvents="none" style={scannerStyles.target} />
    </View>
  )
}

const scannerStyles = StyleSheet.create({
  frame: { borderRadius: 12, overflow: 'hidden', backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center' },
  target: { width: 200, height: 200, borderWidth: 3, borderColor: colors.okBg, borderRadius: 16 },
})
