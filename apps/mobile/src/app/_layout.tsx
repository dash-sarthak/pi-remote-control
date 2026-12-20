import { AppShell } from '@/app-shell';
import { nativePlatform } from '@/platform/native';

/** The app on a real phone. */
export default function RootLayout() {
  return <AppShell platform={nativePlatform} />;
}
