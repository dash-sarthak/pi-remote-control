import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import type { ScannerProps } from '@/platform/platform';
import { radius, spacing } from '@/theme/tokens';

import { Body, Button } from './ui';

/**
 * The phone camera as a QR scanner. Asks for camera permission first and
 * reports each distinct code once (the camera sees the same code many times
 * a second).
 */
export function QrScanner({ onScan }: ScannerProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const last = useRef<string | null>(null);

  if (permission === null) return null;
  if (!permission.granted) {
    return (
      <View style={styles.prompt}>
        <Body tone="muted">The camera scans the QR code your laptop shows.</Body>
        <Button
          label="Allow camera"
          variant="tonal"
          onPress={() => {
            void requestPermission();
          }}
        />
      </View>
    );
  }
  return (
    <CameraView
      style={styles.camera}
      facing="back"
      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
      onBarcodeScanned={({ data }) => {
        if (data === last.current) return;
        last.current = data;
        onScan(data);
      }}
    />
  );
}

const styles = StyleSheet.create({
  camera: { aspectRatio: 1, borderRadius: radius.large, overflow: 'hidden', width: '100%' },
  prompt: { gap: spacing.sm },
});
