import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createContext, useContext, type ReactNode } from 'react';
import { View } from 'react-native';

const Stack = createNativeStackNavigator();
const Content = createContext<ReactNode>(null);
const Subject = () => <>{useContext(Content)}</>;
const Other = () => <View />;

export const navigationRef = createNavigationContainerRef<{ Subject: undefined; Other: undefined }>();

/** Renders children as a focused screen; navigate to 'Other' to blur it. */
export function InNavigator({ children }: { children: ReactNode }) {
  return (
    <Content value={children}>
      <NavigationContainer ref={navigationRef}>
        <Stack.Navigator>
          <Stack.Screen name="Subject" component={Subject} />
          <Stack.Screen name="Other" component={Other} />
        </Stack.Navigator>
      </NavigationContainer>
    </Content>
  );
}

export interface Request {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
  respond(body?: unknown, status?: number, headers?: Record<string, string>): void;
}

/** Replaces fetch with one whose responses the test releases by hand. */
export function mockFetch() {
  const requests: Request[] = [];
  globalThis.fetch = jest.fn(
    (url: string, init?: RequestInit) =>
      new Promise((resolve) => {
        requests.push({
          path: url.replace('http://localhost:4010/_api', ''),
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(init.body as string) : undefined,
          headers: { ...(init?.headers as Record<string, string> | undefined) },
          respond: (body, status = 200, headers = {}) =>
            resolve({
              ok: status < 300,
              status,
              headers: { get: (name: string) => headers[name] ?? null } as Headers,
              text: async () => (body === undefined ? '' : JSON.stringify(body)),
            } as Response),
        });
      }),
  ) as unknown as typeof fetch;
  return requests;
}
