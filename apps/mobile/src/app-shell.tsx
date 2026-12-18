import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { ConnectionBanner } from '@/components/connection-banner';
import { PlatformContext, type AppPlatform } from '@/platform/platform';
import { ConnectionProvider } from '@/state/connection';
import { useColors } from '@/theme/use-colors';

/**
 * The whole app around the router: the platform, the bridge connection, a
 * connection banner on every screen, and the screen stack. The root layout
 * passes the real phone; tests pass fakes at the device boundaries.
 */
export function AppShell({ platform }: { readonly platform: AppPlatform }) {
  return (
    <SafeAreaProvider>
      <PlatformContext.Provider value={platform}>
        <ConnectionProvider>
          <Frame />
        </ConnectionProvider>
      </PlatformContext.Provider>
    </SafeAreaProvider>
  );
}

function Frame() {
  const palette = useColors();
  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: palette.background }}>
      <StatusBar style="auto" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: palette.surface },
          headerTintColor: palette.onSurface,
          contentStyle: { backgroundColor: palette.background },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Projects' }} />
        <Stack.Screen name="pair" options={{ title: 'Pair' }} />
        <Stack.Screen name="project" options={{ title: 'Sessions' }} />
        <Stack.Screen name="session" options={{ title: 'Session' }} />
      </Stack>
      <View>
        <ConnectionBanner />
      </View>
    </SafeAreaView>
  );
}
