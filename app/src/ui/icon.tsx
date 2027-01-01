import type { ReactElement } from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { ICONS, type IconName } from './icon-data';
import { useTheme } from './theme';
import type { Tone } from './types';

/** One of the built-in drawings, as large as the text beside it. It is decoration: what it stands by says it. */
export function Icon({ name, tone, color, size = 20 }: { name: IconName; tone?: Tone | 'muted'; color?: string; size?: number }): ReactElement {
  const { colors } = useTheme();
  const ink = color ?? (tone === undefined || tone === 'neutral' ? colors.text : tone === 'muted' ? colors.muted : colors.tone[tone].fg);
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={ink} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {ICONS[name].map((path) => (
          <Path key={path} d={path} />
        ))}
      </Svg>
    </View>
  );
}
