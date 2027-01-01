// Sign-in for a Lakon app with `users`: an emailed code, a token in secure storage, and who is signed in.
import { NavigationContext, useFocusEffect } from '@react-navigation/native';
import * as SecureStore from 'expo-secure-store';
import { isValidElement, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ActivityIndicator, Keyboard, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api, ApiError, errorMessage, onForbidden, onReturn, onWrite, setAuth } from '../shared/api';
import { tell } from '../ui/dialog';
import { ErrorsAbove, PageContext, SharedLogin } from '../ui/display';
import { finishSignInAddress, forgetAddress } from './linking';
import { Button, dismissToast, PasswordField, Screen, Text, TextField } from '../ui';
import { spacing, useTheme } from '../ui/theme';

export interface User<Role extends string = string> {
  id: string;
  role: Role;
  email?: string;
  username?: string;
  /** Only when the app's users have one. */
  name?: string | null;
}

export type Destination = { name: string; params?: Record<string, unknown> };

type State = { status: 'loading' } | { status: 'failed'; error: string } | { status: 'out'; initial?: boolean; error?: string; handed?: boolean; landing?: string } | { status: 'in'; user: User; destination?: Destination };

const KEY = 'lakon.token';
/** Why the sign-in screen is back, where nobody had done anything. */
const ENDED = 'You have been signed out. Sign in again to carry on.';
let token: string | undefined;
let generation = 0;
let state: State = { status: 'loading' };
const listeners = new Set<() => void>();

function change(next: State) {
  // Messages follow navigation, but private details must not follow a change of account or role.
  if (state.status === 'in' && (next.status !== 'in' || state.user.id !== next.user.id || state.user.role !== next.user.role)) dismissToast();
  // Refreshing a profile still belongs to the same session and may renew its token.
  if (state.status !== 'in' || next.status !== 'in' || state.user.id !== next.user.id) generation++;
  state = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const snapshot = () => state;

// Secure storage is on phones only; in a browser the server keeps the token in an HttpOnly cookie.
const cookies = Platform.OS === 'web';
const stored = !cookies;

/** A token that cannot be stored still works until the app is closed. In a browser there is none here. */
async function keep(next: string | undefined) {
  token = next;
  if (!stored) return;
  try {
    if (next === undefined) await SecureStore.deleteItemAsync(KEY);
    else await SecureStore.setItemAsync(KEY, next);
  } catch {
    // Signing in again next time is all that is lost.
  }
}

function leave(why?: string, landing?: string) {
  // Preserve a visitor's initial deep link, but never carry an old account's address into the next session.
  if (state.status === 'in') forgetAddress();
  void keep(undefined);
  change({ status: 'out', initial: state.status === 'loading', error: why, landing });
}

setAuth({
  token: () => token,
  session: () => generation,
  renewed: (fresh, used) => {
    if (used === token) void keep(fresh);
  },
  // Several requests can be refused at once; only the first still matches.
  refused: (used, poll) => {
    // Found by asking on a timer, the screen would be gone, with what was typed in it, for no reason they can see.
    if (used === (token ?? '') && state.status !== 'out') leave(poll && state.status === 'in' ? ENDED : undefined);
  },
});

/** What was just registered with, until the sign-in screen takes it: kept nowhere else. */
let handed: { email: string; password: string; destination?: Destination } | undefined;

// A later login attempt takes priority even when it ultimately fails.
let loginAttempt = 0;

/** Capture the session and the visit before the form starts waiting for a reply. */
export function useRegistration() {
  const visit = useRef(0);
  useFocusEffect(useCallback(() => () => { visit.current++; }, []));
  return () => {
    const started = visit.current;
    const account = generation;
    const attempt = loginAttempt;
    return (...credentials: Parameters<typeof signInWith>) => {
      if (started === visit.current && account === generation && attempt === loginAttempt) signInWith(...credentials);
    };
  };
}

/** After registering: signs in with what was typed, which leads straight to the emailed code. */
export function signInWith(email: string, password: string, destination?: Destination) {
  if (state.status === 'in') return;
  handed = { email, password, destination };
  change({ status: 'out', handed: true });
}

/** A sign-in link is redundant on the sign-in page itself and after signing in. */
export function SignedOutOnly({ children }: { children: ReactNode }) {
  const { inline, signInLink } = useContext(PageContext);
  const shown = !!useSignedOut() && !inline;
  // The compiler wraps the direct sign-in button, whose condition can change.
  const enabled = shown && isValidElement<{ disabled?: boolean }>(children) && !children.props.disabled;
  useLayoutEffect(() => {
    if (enabled) return signInLink?.();
  }, [enabled, signInLink]);
  return shown ? <>{children}</> : null;
}

/** Hide the menu link while its registration form is already on the sign-in page. */
export function OutsideInline({ children }: { children: ReactNode }) {
  return useContext(PageContext).inline ? null : <>{children}</>;
}

/** A public form cannot switch accounts after consuming an invitation. */
export function RegistrationGate({ children }: { children: ReactNode }) {
  return useSignedOut() ? <>{children}</> : <Text>Sign out to create an account.</Text>;
}

/** Only the public navigator uses these one-session destinations. */
export function useSignedOut() {
  const current = useSyncExternalStore(subscribe, snapshot);
  return current.status === 'out' ? current : undefined;
}

/** Finds who the stored token belongs to. Only a refusal signs out: a server out of reach can be tried again. */
async function restore() {
  // A later mount or retry owns the session as soon as it starts its own check.
  const loading: State = { status: 'loading' };
  change(loading);
  if (token === undefined && stored) {
    try {
      const saved = await SecureStore.getItemAsync(KEY);
      if (state !== loading) return;
      token = saved ?? undefined;
    } catch {
      if (state !== loading) return;
      token = undefined;
    }
  }
  // A browser cannot see its cookie, so only the server knows.
  if (token === undefined && !cookies) return change({ status: 'out', initial: true });
  try {
    const user = await api<User>('/_me');
    if (state === loading) change({ status: 'in', user });
  } catch (error) {
    if (state !== loading) return;
    if (error instanceof ApiError && error.status === 401) return leave();
    change({ status: 'failed', error: errorMessage(error) });
  }
}

/** Asks again who is signed in: their name and email can change. A failure leaves them as they were. */
async function refresh() {
  const session = state;
  const asked = token;
  try {
    const user = await api<User>('/_me');
    // A reply from before sign-out must not bring the previous account back.
    if (session !== state) return;
    // In a browser, another tab may have signed in, or in as someone else, whose screens must start afresh.
    if (cookies && state.status === 'out') return change({ status: 'in', user });
    if (cookies && state.status === 'in' && user.id !== state.user.id) return window.location.reload();
    if (token === asked && state.status === 'in' && JSON.stringify(user) !== JSON.stringify(state.user)) change({ status: 'in', user });
  } catch {
    // A refusal has already signed them out.
  }
}

/**
 * Where a request can change a role, asks again who is signed in after each one, as what is shown goes by it.
 * Also after a refusal: the change may have been made in another window.
 */
export function useRoleChanges(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const again = () => void refresh();
    const stop = [onWrite(again), onForbidden(again)];
    return () => stop.forEach((each) => each());
  }, [on]);
}

/**
 * The `signOut` action. It signs out of this device even when the server cannot be told. A browser cannot:
 * only the server can take its cookie away, so there a failure is said and they stay signed in.
 */
export async function signOut(landing?: string): Promise<void> {
  try {
    await api('/_signout', { method: 'POST' });
  } catch (error) {
    if (cookies && !(error instanceof ApiError && error.status === 401)) return tell('Could not sign out', explain(error));
  }
  if (state.status === 'in') leave(undefined, landing);
}

/**
 * Who is signed in, with the role as one of the app's choices. Only for screens inside a `Session`.
 * `own`: the screen shows their name or email, so these are asked for again when it is focused and after a change.
 */
export function useUser<Role extends string>(roles: readonly Role[], own = false): User<Role> & { name: string | null; email: string; username: string } {
  const current = useSyncExternalStore(subscribe, snapshot);
  // A screen that is on its way out after signing out still renders once.
  const [last, setLast] = useState(current.status === 'in' ? current.user : undefined);
  if (current.status === 'in' && current.user !== last) setLast(current.user);
  const user = current.status === 'in' ? current.user : last;
  const role = roles.find((entry) => entry === user?.role) ?? roles[0]!;
  useFocusEffect(
    useCallback(() => {
      if (!own) return;
      void refresh();
      return onWrite(() => void refresh());
    }, [own]),
  );
  return { id: user?.id ?? '', role, email: user?.email ?? '', username: user?.username ?? '', name: user?.name ?? null };
}

/** Shows the app to someone signed in, and the sign-in screen to everyone else. */
export function Session({
  name,
  roles,
  children,
  signedOut,
  passwords,
  usernames,
  signInLabels,
  signInBlank,
  signInError,
}: {
  name: string;
  roles: readonly string[];
  passwords?: boolean;
  usernames?: boolean | 'email' | 'exact';
  signInLabels?: readonly [string, string];
  signInBlank?: string;
  signInError?: string;
  children: (user: User, destination?: Destination) => ReactNode;
  /** Instead of the sign-in screen alone, when there are screens anyone may see. */
  signedOut?: ReactNode;
}) {
  // A remount must not open the last account’s home before checking the current session.
  const [ready, setReady] = useState(false);
  const session = useSyncExternalStore(subscribe, snapshot);
  const current: State = ready ? session : { status: 'loading' };
  const { colors } = useTheme();
  useEffect(() => {
    let active = true;
    void restore().then(() => {
      if (active) setReady(true);
    });
    // Another tab may have signed out, or in as someone else.
    const stop = onReturn(() => void refresh());
    return () => {
      active = false;
      stop?.();
    };
  }, []);

  if (current.status === 'in' && roles.includes(current.user.role)) return children(current.user, current.destination);
  if (current.status === 'out') return signedOut ?? <SignIn name={name} passwords={passwords} usernames={usernames} signInLabels={signInLabels} signInBlank={signInBlank} signInError={signInError} />;
  const problem =
    current.status === 'failed'
      ? current.error
      : current.status === 'in'
        ? 'This version of the app does not know your role. Update the app.'
        : undefined;
  return (
    <SafeAreaView style={[styles.center, { backgroundColor: colors.background }]}>
      {problem === undefined ? (
        <ActivityIndicator size="large" color={colors.primary} accessibilityLabel="Loading" />
      ) : (
        <>
          <View accessibilityRole="alert" accessible>
            <Text>{problem}</Text>
          </View>
          <Button title="Retry" onPress={() => void restore()} />
          {current.status === 'in' && <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />}
        </>
      )}
    </SafeAreaView>
  );
}

/** A failure as the person can act on it. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVALID_EMAIL = 'Enter a valid email address';

const explain = (error: unknown) => (error instanceof ApiError ? error.message : "Can't reach the server. Check your connection and try again.");

/** Counted as the server counts: in code points. */
const size = (password: string) => [...password.normalize('NFC')].length;

/**
 * What is typed in a box, and in `now` the same as soon as it is typed: Return, or a tap, can come before the
 * screen has been drawn with the last letter, and what is sent has to be what was typed.
 */
function useTyped() {
  const [value, set] = useState('');
  const now = useRef(value);
  const type = useCallback((text: string) => {
    now.current = text;
    set(text);
  }, []);
  return [value, type, now] as const;
}

export function SignIn({ name, links, standalone, notice, header, inline, sharedLogin, passwords, usernames, emailLabel, signInLabels, signInBlank, signInError }: { name: string; links?: (challenge: boolean) => ReactNode; standalone?: boolean; notice?: string; header?: ReactNode; inline?: ReactNode; sharedLogin?: boolean; emailLabel?: boolean; passwords?: boolean; usernames?: boolean | 'email' | 'exact'; signInLabels?: readonly [string, string]; signInBlank?: string; signInError?: string }) {
  const shared = sharedLogin && usernames && passwords;
  const textUsername = usernames === true || usernames === 'exact';
  const loginLabel = signInLabels?.[0] ?? (textUsername && !emailLabel ? 'Username' : 'Email');
  const missingUsername = `Enter your ${loginLabel.toLowerCase()}`;
  const { colors } = useTheme();
  const before = useSyncExternalStore(subscribe, snapshot);
  const why = before.status === 'out' ? before.error : undefined;
  const [email, setEmail, typedEmail] = useTyped();
  /** Set once a code has been asked for. */
  const [challenge, setChallenge] = useState<string>();
  const [code, setCode, typedCode] = useTyped();
  const [password, setPassword, typedPassword] = useTyped();
  /** The code was asked for with the password, and not instead of it. */
  const [withPassword, setWithPassword] = useState(false);
  /** That password was the one just registered with, so nothing is said to be wrong. */
  const [registered, setRegistered] = useState(false);
  /** Set with an emailed code, to replace a password or make one. */
  const [fresh, setFresh, typedFresh] = useTyped();
  const above = useContext(ErrorsAbove);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Someone else set their password: the code signs in only with one of their own. The code that was right.
  const [choose, setChoose] = useState<string>();
  const [freshError, setFreshError] = useState<string>();

  /** A new code or another address: what was asked of the last is over. */
  const forgetChoice = () => {
    setChoose(undefined);
    setFreshError(undefined);
  };

  /** Says why not. The keyboard would cover it on the first screen, whose boxes keep it after Return. */
  const refuse = (problem: string) => {
    setError(problem);
    if (challenge === undefined && Platform.OS !== 'web') Keyboard.dismiss();
  };

  // `busy` is of the last drawing: a code typed to the end and Return can come before the next.
  const working = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (working.current) return;
    loginAttempt++;
    working.current = true;
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    try {
      await work();
    } catch (failure) {
      refuse(explain(failure));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const afterCode = useRef<Destination | undefined>(undefined);
  const enter = async (reply: { token?: string; user: User }, destination?: Destination) => {
    await keep(reply.token);
    finishSignInAddress();
    change({ status: 'in', user: reply.user, destination });
  };

  /** Signs in, or leads to the emailed code: the server does not say which of the reasons it was. */
  const attempt = (typed: string, secret: string, handedOver = false, destination?: Destination) =>
    run(async () => {
      const address = usernames === 'exact' ? typed : typed.trim();
      // Use the submitted copy once. A retry needs a fresh password.
      if (usernames) setPassword('');
      const failure = usernames ? signInError : undefined;
      if (usernames && signInBlank && (!address.trim() || !secret)) return refuse(signInBlank);
      if (textUsername && !address.trim()) return refuse(failure ?? missingUsername);
      if (!textUsername && !EMAIL.test(address)) return refuse(failure ?? INVALID_EMAIL);
      if (!secret) return refuse(failure ?? 'Enter your password');
      if (usernames) {
        try {
          const reply = await api<{ token?: string; user: User }>('/_signin/password', { method: 'POST', body: { username: address, password: secret } });
          return enter(reply, destination);
        } catch (failure) {
          if (failure instanceof ApiError && failure.status === 401) return refuse(signInError ?? 'Sign-in failed.');
          throw failure;
        }
      }
      const reply = await api<{ challenge?: string; token?: string; user?: User }>('/_signin/password', { method: 'POST', body: { email: address, password: secret } });
      if (reply.user) return enter({ token: reply.token, user: reply.user }, destination);
      afterCode.current = destination;
      setWithPassword(true);
      setRegistered(handedOver);
      forgetChoice();
      setEmail(address);
      setChallenge(reply.challenge);
      setCode('');
    });

  const back = () => {
    afterCode.current = undefined;
    setChallenge(undefined);
    setWithPassword(false);
    setFresh('');
    forgetChoice();
    setError(undefined);
    setNote(undefined);
  };

  const waiting = before.status === 'out' && before.handed;
  useEffect(() => {
    if (!waiting) return;
    // After this drawing, as it sets what is drawn.
    queueMicrotask(() => {
      const given = handed;
      if (!given) return;
      handed = undefined;
      // So that registering again hands over again.
      if (state.status === 'out') change({ status: 'out', error: state.error });
      back();
      setEmail(given.email);
      // Use the registration password once, without filling the sign-in field.
      setPassword('');
      void attempt(given.email, given.password, true, given.destination);
    });
    // Only when something is handed over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  // A screen behind another one keeps no password.
  const navigation = useContext(NavigationContext);
  useEffect(
    () =>
      navigation?.addListener('blur', () => {
        setPassword('');
        setFresh('');
      }),
    [navigation, setFresh, setPassword],
  );

  // Return gives the box's own text: a last letter typed in the same burst is not in `email` yet.
  const send = (again: boolean, typed = typedEmail.current) =>
    run(async () => {
      const address = typed.trim();
      if (!EMAIL.test(address)) return refuse(INVALID_EMAIL);
      const reply = await api<{ challenge: string }>('/_signin', { method: 'POST', body: { email: address } });
      setWithPassword(false);
      forgetChoice();
      setPassword('');
      setEmail(address);
      setChallenge(reply.challenge);
      setCode('');
      if (again) setNote('A new code is on its way.');
    });

  const verify = (entered: string, chosen = typedFresh.current) =>
    run(async () => {
      if (!/^\d{8}$/.test(entered)) return setError('Enter the 8-digit code');
      if (choose && !chosen) return setFreshError('Choose your own password');
      if (chosen && size(chosen) < 8) return setFreshError(choose ? 'A password has 8 characters or more.' : 'A password has 8 characters or more. Lengthen it, or leave it empty.');
      setFreshError(undefined);
      // In a browser the token is in the cookie, not in the reply.
      const body = chosen ? { challenge, code: entered, password: chosen } : { challenge, code: entered };
      try {
        await enter(await api<{ token?: string; user: User }>('/_signin/verify', { method: 'POST', body }), afterCode.current);
      } catch (failure) {
        const wrong = failure instanceof ApiError ? failure.fields?.password : undefined;
        if (wrong === undefined) throw failure;
        // The code is not used up: it is the password that is to be chosen, or chosen again.
        if (chosen) return setFreshError(wrong);
        setChoose(entered);
      }
    });

  return (
    <SafeAreaView edges={['top']} style={[styles.fill, { backgroundColor: colors.background }]}>
      <Screen scroll>
        <Text variant="title">{name}</Text>
        {challenge === undefined && header && <View style={busy ? { display: 'none' } : undefined}>{header}</View>}
        {(above || shared) && (error || (challenge !== undefined && freshError)) && (
          <View accessible accessibilityRole="alert"><Text tone="danger">{error || freshError}</Text></View>
        )}
        {notice && challenge === undefined && <Text>{notice}</Text>}
        {challenge === undefined ? (
          <>
            {why !== undefined && (
              <View accessible accessibilityRole="alert">
                <Text>{why}</Text>
              </View>
            )}
            {!shared && (
              <>
                <Text tone="muted">{usernames ? `Sign in with your ${loginLabel.toLowerCase()} and password.` : passwords ? 'Sign in with your email and password, or with a code sent to your email.' : 'Sign in with a code sent to your email.'}</Text>
                <TextField
                  key="email"
                  label={loginLabel}
                  value={email}
                  onChange={(text) => {
                    setEmail(text);
                    if ((usernames && (error === signInBlank || error === signInError)) || (error === INVALID_EMAIL && EMAIL.test(text.trim())) || (error === missingUsername && text.trim())) setError(undefined);
                  }}
                  error={above || (passwords && error !== INVALID_EMAIL && error !== missingUsername) ? undefined : error}
                  keyboardType={textUsername && !emailLabel ? 'default' : 'email-address'}
                  autoCapitalize="none"
                  autoComplete={passwords ? 'username' : 'email'}
                  textContentType={passwords ? 'username' : 'emailAddress'}
                  submitBehavior="submit"
                  onSubmit={(text) => void (passwords ? attempt(text, typedPassword.current) : send(false, text))}
                />
                {passwords ? (
                  <>
                    <PasswordField
                      key="password"
                      label="Password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(text) => {
                        setPassword(text);
                        setError(undefined);
                      }}
                      error={above || error === INVALID_EMAIL || error === missingUsername ? undefined : error}
                      submitBehavior="submit"
                      onSubmit={(text) => void attempt(typedEmail.current, text)}
                    />
                    <Button title={signInLabels?.[1] ?? 'Sign in'} loading={busy} onPress={() => void attempt(typedEmail.current, typedPassword.current)} />
                    {!usernames && <Button title="Email me a code instead" variant="secondary" disabled={busy} onPress={() => void send(false)} />}
                  </>
                ) : (
                  <Button title="Send code" loading={busy} onPress={() => void send(false)} />
                )}
              </>
            )}
          </>
        ) : (
          <>
            <Text tone="muted">
              {choose !== undefined
                ? `${choose === code ? 'Your code is right. ' : ''}Choose your own password to finish signing in.`
                : withPassword && registered
                ? `Almost done. If ${email.trim()} is new here, an 8-digit code is on its way to it.`
                : withPassword
                ? `${signInError ?? "That email and password don't match, or this is your first time here."} If it is your first time, an 8-digit code is on its way to ${email.trim()}.`
                : `If ${email.trim()} can sign in, an 8-digit code is on its way to it.`}
            </Text>
            <TextField
              key="code"
              label="Code"
              value={code}
              onChange={(text) => {
                const digits = text.replace(/\D/g, '').slice(0, 8);
                setCode(digits);
                // What was said was of the code as it stood.
                setError(undefined);
                // A code filled in by the system, or typed to the end, needs no button.
                // With a new password being typed beside it, the button says when both are ready.
                if (digits.length === 8 && code.length !== 8 && !typedFresh.current && !choose) void verify(digits);
              }}
              error={above ? undefined : error}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              autoFocus
              onSubmit={(text) => void verify(text.replace(/\D/g, '').slice(0, 8))}
            />
            {passwords && (!withPassword || choose) && (
              <PasswordField
                key="fresh"
                label={choose ? 'Your own password' : 'New password (optional)'}
                autoComplete="new-password"
                value={fresh}
                onChange={(text) => {
                  setFresh(text);
                  setError(undefined);
                  setFreshError(undefined);
                }}
                error={above ? undefined : freshError}
                onSubmit={(text) => void verify(typedCode.current, text)}
              />
            )}
            {note !== undefined && <Text tone="success">{note}</Text>}
            <Button title="Sign in" loading={busy} onPress={() => void verify(typedCode.current)} />
            {withPassword ? (
              <>
                <Button title="Try the password again" variant="secondary" disabled={busy} onPress={back} />
                <Button title="Email me a code instead" variant="secondary" disabled={busy} onPress={() => void send(false)} />
              </>
            ) : (
              <Button title="Resend code" variant="secondary" disabled={busy} onPress={() => void send(true)} />
            )}
            <Button title="Use a different email" variant="secondary" disabled={busy} onPress={back} />
          </>
        )}
        {challenge === undefined && inline && <View style={busy ? { display: 'none' } : undefined}>
          <SharedLogin value={shared ? { label: signInLabels?.[1] ?? 'Sign in', attempt, clear: () => setError(undefined) } : undefined}>
            {inline}
          </SharedLogin>
        </View>}
        {/* The code prompt replaces the embedded page, including any navigation it supplied. */}
        {!busy && (!standalone || challenge !== undefined) && links?.(challenge !== undefined)}
      </Screen>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.lg },
});
