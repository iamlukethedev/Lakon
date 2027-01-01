// A picture field of a form: what is chosen is shown, converted on the device, and sent as JPEG.
import { useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Platform, StyleSheet, View } from 'react-native';
import { Button, Field } from '../../ui/controls';
import { Text } from '../../ui/display';
import { spacing, useTheme } from '../../ui/theme';
import type { FieldBinding, Validator } from '../../ui/types';

/** `data` is the picture as base64; it is empty while the picture is being prepared. */
export type PhotoValue = { uri: string; data: string } | null;

export const photoReady: Validator<PhotoValue> = (value) => (value && !value.data ? 'Wait until the photo is ready' : undefined);

/** The longest side that is sent, and the most bytes: the server takes a little more of both. */
export const LONGEST = 2000;
export const MOST_BYTES = 3_000_000;
export const bytesOf = (data: string) => Math.floor((data.length * 3) / 4);

/** Said under the field. `denied`: the device must be told to allow it. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly denied = false,
  ) {
    super(message);
  }
}

export const TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'];

/** `max` and the type are judged on the file as it was chosen, before anything is done to it. */
export function judge(type: string | undefined, size: number | undefined, max: number | undefined, words: string | undefined): void {
  if (type && !TYPES.includes(type.toLowerCase())) throw new Refused(words ?? 'Choose a JPEG, PNG or HEIC photo');
  if (max !== undefined && size !== undefined && size > max * 1_000_000) throw new Refused(words ?? `Choose a photo of ${max} MB or less`);
}

export type Source = {
  title: string;
  /** Resolves with `null` when nothing was chosen. `started` is called once something was. */
  pick(started: () => void): Promise<PhotoValue>;
};

export type PhotoProps = FieldBinding<PhotoValue> & {
  label: string;
  /** The most the chosen file may be, in MB. */
  max: number;
  /** What the app's author says of a file that is refused. */
  refusal?: string;
};

export function PhotoFrame({ label, value, error, onChange, refusal, sources }: PhotoProps & { sources: Source[] }) {
  const { colors, shape } = useTheme();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Refused>();

  /** What the box holds now: it can be emptied, or filled again, while a picture is on its way. */
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  const attempt = useRef(0);
  const picking = useRef(false);

  const choose = async (source: Source) => {
    // A phone's picker always answers, so a second press waits for it. A browser's file box may never say it
    // was closed: there the latest press is the one that counts.
    if (busy || (picking.current && Platform.OS !== 'web')) return;
    picking.current = true;
    const mine = ++attempt.current;
    setRefused(undefined);
    const before = value;
    /** Stands in the box while the picture is prepared. */
    const waiting = { uri: '', data: '' };
    let started = false;
    const wanted = () => mine === attempt.current && (!started || latest.current === waiting);
    try {
      // Busy only once something is chosen: a file box that is closed may never say so.
      const picked = await source.pick(() => {
        if (mine !== attempt.current) return;
        started = true;
        setBusy(true);
        latest.current = waiting;
        onChange(waiting);
      });
      if (picked && wanted()) onChange(picked);
    } catch (problem) {
      if (!wanted()) return;
      if (started) onChange(before);
      setRefused(problem instanceof Refused ? problem : new Refused(refusal ?? "That photo couldn't be read"));
    } finally {
      if (mine === attempt.current) {
        setBusy(false);
        picking.current = false;
      }
    }
  };

  return (
    <Field label={label} error={refused?.message ?? error}>
      {!!value &&
        (value.data ? (
          <Image accessibilityLabel={`${label}: chosen photo`} source={{ uri: value.uri }} resizeMode="cover" style={[styles.preview, { borderRadius: Math.min(shape.card, 12), backgroundColor: colors.highlight }]} />
        ) : (
          <View style={styles.preview}>
            <ActivityIndicator color={colors.muted} />
            <Text variant="caption">Preparing the photo</Text>
          </View>
        ))}
      <View style={styles.buttons}>
        {sources.map((source) => (
          <Button key={source.title} title={source.title} accessibilityLabel={`${source.title}, ${label}`} variant="secondary" small disabled={busy} onPress={() => void choose(source)} />
        ))}
        {!!value?.data && <Button title="Clear" accessibilityLabel={`Clear, ${label}`} variant="bare" small onPress={() => onChange(null)} />}
        {refused?.denied && Platform.OS !== 'web' && <Button title="Open settings" variant="bare" small onPress={() => void Linking.openSettings()} />}
      </View>
    </Field>
  );
}

const styles = StyleSheet.create({
  preview: { width: 160, height: 160, alignItems: 'center', justifyContent: 'center' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
