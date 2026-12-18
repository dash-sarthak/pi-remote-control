import { PairingError } from '@pirc/client';
import { Stack, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, TextInput } from 'react-native';

import { Body, Button, Screen, Title } from '@/components/ui';
import { usePlatform } from '@/platform/platform';
import { useConnection } from '@/state/connection';
import { useColors } from '@/theme/use-colors';
import { radius, spacing, type } from '@/theme/tokens';

/** What to tell the person for each way pairing can fail. */
export function pairingFailureMessage(error: unknown): string {
  if (!(error instanceof PairingError)) return 'Pairing failed unexpectedly. Try again.';
  switch (error.code) {
    case 'invalid_link':
      return "That isn't a pairing code. On the laptop, run `pair` and scan the QR code it shows.";
    case 'invalid_code':
      return 'This code was already used or has expired. Run `pair` on the laptop again for a new one.';
    case 'pairing_locked':
      return 'Pairing is locked after too many wrong codes. Restart the bridge on the laptop, then pair again.';
    case 'unreachable':
      return "Can't reach your laptop. Check that the bridge is running and Tailscale is on, on both devices.";
    case 'invalid_request':
    case 'unexpected_response':
      return 'The address in the code answered, but not as a pi bridge. Run `pair` on the laptop again.';
  }
}

/** Pairs the phone: scan the QR code from `pair`, or paste its link. */
export default function PairScreen() {
  const { Scanner } = usePlatform();
  const { pair } = useConnection();
  const router = useRouter();
  const palette = useColors();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inFlight = useRef(false);

  const submit = async (text: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await pair(text);
      router.replace('/');
    } catch (error) {
      setFailure(pairingFailureMessage(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Pair' }} />
      <Title>Pair with your laptop</Title>
      <Body tone="muted">
        On the laptop, run `pnpm --filter @pirc/bridge pair` and point the camera at the QR code it
        shows.
      </Body>
      <Scanner
        onScan={(text) => {
          void submit(text);
        }}
      />
      <TextInput
        accessibilityLabel="Pairing link"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setLink}
        placeholder="…or paste the pirc://pair link"
        placeholderTextColor={palette.onSurfaceVariant}
        style={[
          type.bodyLarge,
          styles.input,
          { borderColor: palette.outline, color: palette.onSurface },
        ]}
        value={link}
      />
      <Button
        label={busy ? 'Pairing…' : 'Pair'}
        disabled={busy || link.trim().length === 0}
        onPress={() => {
          void submit(link);
        }}
      />
      {failure === null ? null : <Body tone="error">{failure}</Body>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  input: {
    borderRadius: radius.small,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
});
