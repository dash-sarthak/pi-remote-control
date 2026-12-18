import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useConnection } from '@/state/connection';
import { useColors } from '@/theme/use-colors';
import { spacing } from '@/theme/tokens';

import { Body, Button } from './ui';

/**
 * Says what is wrong with the connection, when anything is: still
 * connecting, the laptop unreachable (retrying), the pairing revoked (with
 * "Pair again"), or a protocol mismatch. Shows nothing while connected.
 */
export function ConnectionBanner() {
  const { view, forget } = useConnection();
  const router = useRouter();
  const palette = useColors();
  if (view.phase !== 'paired') return null;
  const { state } = view;

  let message: string | undefined;
  let action: { label: string; onPress: () => void } | undefined;
  switch (state.status) {
    case 'connecting':
      message =
        state.attempt === 1 ? 'Connecting to your laptop…' : "Can't reach your laptop. Retrying…";
      break;
    case 'waiting':
      message = `Can't reach your laptop. Retrying in ${Math.ceil(state.retryInMs / 1000)} s… Is the bridge running, and Tailscale on?`;
      break;
    case 'unpaired':
      message = 'This phone is no longer paired with your laptop.';
      action = {
        label: 'Pair again',
        onPress: () => {
          void forget().then(() => {
            router.replace('/pair');
          });
        },
      };
      break;
    case 'incompatible':
      message = `Your laptop's bridge speaks protocol ${state.bridgeVersion}, which this app does not. Update the app or the bridge.`;
      break;
    case 'open':
    case 'closed':
      return null;
  }
  return (
    <View
      accessibilityRole="alert"
      style={[styles.banner, { backgroundColor: palette.errorContainer }]}
    >
      <Body>{message}</Body>
      {action === undefined ? null : <Button label={action.label} onPress={action.onPress} />}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { gap: spacing.sm, padding: spacing.md },
});
