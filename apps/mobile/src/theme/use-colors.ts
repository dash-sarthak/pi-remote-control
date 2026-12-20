import { useColorScheme } from 'react-native';

import { colors } from './tokens';

/** The colour roles for the phone's current light or dark scheme. */
export function useColors(): (typeof colors)[keyof typeof colors] {
  return useColorScheme() === 'dark' ? colors.dark : colors.light;
}
