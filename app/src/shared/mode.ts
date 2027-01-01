/// <reference types="expo/types" />
/** `EXPO_PUBLIC_SCREENS=react` runs the hand-written screens instead of the ones built from Lakon. */
export const useReactScreens = process.env.EXPO_PUBLIC_SCREENS === 'react';
