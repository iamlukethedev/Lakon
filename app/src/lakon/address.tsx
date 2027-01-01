// Where a release build finds its server. One built without the address, or with one that sends
// sign-in codes and tokens in the clear, says so as it starts.
import type { ComponentType, ReactElement } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

/** This machine and private networks, where plain http is how a build is tried out. */
const NEAR = /^(localhost|[a-z0-9-]+\.localhost|[a-z0-9-]+\.local|\[::1\]|(127|10)(\.\d+){3}|192\.168(\.\d+){2}|169\.254(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2})$/i;

export function addressProblem(url: string | undefined): string | undefined {
  if (!url) {
    return 'This build was made without EXPO_PUBLIC_API_URL, so it has no server to talk to. Build it again with EXPO_PUBLIC_API_URL=https://your-server.';
  }
  const [, scheme, host] = /^(https?):\/\/(\[[^\]]*\]|[^/:?#]*)/i.exec(url) ?? [];
  if (scheme?.toLowerCase() === 'https' || (scheme && NEAR.test(host!))) return undefined;
  return `This build points at ${url}. Outside this machine and a private network the server has to be https://. Set EXPO_PUBLIC_API_URL and build again.`;
}

/** `app`, or in a release build with a bad address, the reason why not. */
export function withServerAddress(app: ComponentType): ComponentType {
  // Written in full, so that the build puts the value here.
  // In a browser the server is the one that gave the page.
  const problem = __DEV__ || Platform.OS === 'web' ? undefined : addressProblem(process.env.EXPO_PUBLIC_API_URL);
  if (problem === undefined) return app;
  return function WrongAddress(): ReactElement {
    return (
      <View style={styles.screen} accessible accessibilityRole="alert">
        <Text style={styles.title}>Wrong server address</Text>
        <Text style={styles.text}>{problem}</Text>
      </View>
    );
  };
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'center', padding: 24, gap: 12, backgroundColor: '#b00020' },
  title: { color: '#ffffff', fontSize: 22, fontWeight: '700' },
  text: { color: '#ffffff', fontSize: 16 },
});
