import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { ApiError } from '../src/shared/api';
import { rules, useForm, useMutation } from '../src/ui';

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
beforeEach(() => alert.mockClear());

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useMutation', () => {
  test('ignores repeat calls while pending', async () => {
    const work = deferred();
    const mutate = jest.fn(() => work.promise);
    const onSuccess = jest.fn();
    const { result } = await renderHook(() => useMutation<number>(mutate, { onSuccess }));
    await act(async () => {
      void result.current.run(1);
      void result.current.run(2);
    });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);
    await act(async () => work.resolve());
    expect(result.current.pending).toBe(false);
    expect(onSuccess).toHaveBeenCalledWith(1);
  });

  test('rolls back and alerts on failure', async () => {
    const rollback = jest.fn();
    const onSuccess = jest.fn();
    const { result } = await renderHook(() =>
      useMutation<void>(() => Promise.reject(new Error('Nope')), { onMutate: () => rollback, onSuccess }),
    );
    await act(() => result.current.run());
    expect(rollback).toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Something went wrong', 'Nope');
  });

  test('still reports success after the screen has gone', async () => {
    const work = deferred();
    const onSuccess = jest.fn();
    const { result, unmount } = await renderHook(() => useMutation<void>(() => work.promise, { onSuccess }));
    await act(async () => {
      void result.current.run();
    });
    await unmount();
    await act(async () => work.resolve());
    expect(onSuccess).toHaveBeenCalled();
  });
});

interface Values {
  name: string;
  note: string;
}

const form = (onSubmit: (values: Values) => Promise<unknown>, needNote = false) =>
  renderHook(
    (props: { onSubmit: (values: Values) => Promise<unknown>; needNote: boolean }) =>
      useForm<Values>({
        initialValues: { name: '', note: '' },
        rules: { name: [rules.required('Name?')], note: props.needNote ? [rules.required('Note?')] : [] },
        onSubmit: props.onSubmit,
        successMessage: 'Done',
      }),
    { initialProps: { onSubmit, needNote } },
  );

describe('useForm', () => {
  test('validates on submit, then live, and trims', async () => {
    const onSubmit = jest.fn(async () => {});
    const { result } = await form(onSubmit);
    await act(() => result.current.field('name').onChange('  '));
    expect(result.current.field('name').error).toBeUndefined();
    await act(async () => result.current.submit());
    expect(result.current.field('name').error).toBe('Name?');
    expect(onSubmit).not.toHaveBeenCalled();

    await act(() => result.current.field('name').onChange(' Ann '));
    expect(result.current.field('name').error).toBeUndefined();
    await act(async () => result.current.submit());
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Ann', note: '' });
    expect(alert).toHaveBeenCalledWith('Done');
  });

  test('uses the latest rules and onSubmit, without flagging newly required untouched fields', async () => {
    const first = jest.fn(async () => {});
    const second = jest.fn(async () => {});
    const { result, rerender } = await form(first);
    await act(async () => result.current.submit());
    await rerender({ onSubmit: second, needNote: true });
    expect(result.current.field('note').error).toBeUndefined();
    await act(() => result.current.field('name').onChange('Ann'));
    await act(async () => result.current.submit());
    expect(result.current.field('note').error).toBe('Note?');
    await act(() => result.current.field('note').onChange('hi'));
    await act(async () => result.current.submit());
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ name: 'Ann', note: 'hi' });
  });

  test('blocks double submits and alerts on failure', async () => {
    const work = deferred();
    const onSubmit = jest.fn(() => work.promise);
    const { result } = await form(onSubmit);
    await act(() => result.current.field('name').onChange('Ann'));
    await act(async () => {
      result.current.submit();
      result.current.submit();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(result.current.submitting).toBe(true);
    await act(async () => work.reject(new Error('Offline')));
    expect(result.current.submitting).toBe(false);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Something went wrong', 'Offline');
  });
});

describe('what the server refuses about one field', () => {
  const refusal = (fields: Record<string, string>) => () => Promise.reject(new ApiError(Object.values(fields)[0]!, 409, fields));
  const form = (fields: Record<string, string>, sent?: Record<string, 'link' | ''>) =>
    renderHook(() => {
      const made = useForm({ initialValues: { link: 'x' }, onSubmit: refusal(fields), sent });
      made.field('link');
      return made;
    });

  test('is shown beside it, under whatever name it was sent, until it is edited', async () => {
    const { result } = await form({ address: 'No programs' }, { address: 'link' });
    await act(async () => result.current.submit());
    expect(result.current.field('link').error).toBe('No programs');
    expect(alert).not.toHaveBeenCalled();
    await act(async () => result.current.field('link').onChange('y'));
    expect(result.current.field('link').error).toBeUndefined();
  });

  test('is alerted when no field on screen is that input', async () => {
    for (const [fields, sent] of [[{ other: 'No' }, undefined], [{ link: 'No' }, { link: '' as const }]] as const) {
      alert.mockClear();
      const { result } = await form(fields, sent);
      await act(async () => result.current.submit());
      expect(alert).toHaveBeenCalledWith('No');
    }
  });
});

test('what is said of a field no longer on screen is alerted', async () => {
  let shown = true;
  const { result, rerender } = await renderHook(() => {
    const made = useForm({ initialValues: { link: 'x' }, onSubmit: () => Promise.reject(new ApiError('No', 409, { link: 'No' })) });
    if (shown) made.field('link');
    return made;
  });
  shown = false;
  await rerender(undefined);
  await act(async () => result.current.submit());
  expect(alert).toHaveBeenCalledWith('No');
});

test('registration shows one error and withholds both secrets when checking an invitation', async () => {
  const initialValues = { code: 'used', password: 'short', repeat: 'other' };
  const submit = jest.fn(async (values: typeof initialValues) => {
    if (values.code === 'bad') throw new ApiError('Invalid input', 400, { password: 'Required', code: 'Invalid code' });
    if (values.code === 'used') throw new ApiError('Used', 409, { code: 'Used' });
    throw new ApiError('Invalid input', 400, { password: 'Required' });
  });
  const { result } = await renderHook(() => useForm({
    initialValues, secret: ['password', 'repeat'], registration: 'password',
    rules: values => ({
      password: [rules.required('Missing'), rules.password(10, 'Short')],
      repeat: [rules.required('Missing'), value => value === values.password ? undefined : 'Mismatch'],
    }),
    onSubmit: submit,
  }));
  const field = (name: keyof typeof initialValues) => result.current.field(name);
  const retype = () => act(() => {
    field('password').onChange('short');
    field('repeat').onChange('other');
  });
  field('code');
  await act(async () => result.current.submit());
  expect(submit).toHaveBeenCalledWith({ code: 'used', password: '', repeat: '' });
  expect(field('code').error).toBe('Used');
  expect(field('password').error).toBeUndefined();
  expect(field('repeat').error).toBeUndefined();
  await retype();
  await act(() => field('code').onChange('bad'));
  field('code');
  field('password');
  await act(async () => result.current.submit());
  expect(field('code').error).toBe('Invalid code');
  expect(field('password').error).toBeUndefined();
  await retype();
  await act(() => field('code').onChange('open'));
  field('password');
  await act(async () => result.current.submit());
  expect(field('password').error).toBe('Short');
  expect(field('repeat').error).toBeUndefined();
  await retype();
  await act(() => field('repeat').onChange(''));
  await act(async () => result.current.submit());
  expect(field('repeat').error).toBe('Missing');
  expect(field('password').error).toBeUndefined();
  expect(submit).toHaveBeenCalledTimes(3);
});

test('registration can check the password before asking about the invitation', async () => {
  const initialValues = { username: '', password: 'ninechars', repeat: 'different', code: 'used' };
  const submit = jest.fn(async () => {
    throw new ApiError('Used', 409, { code: 'Used' });
  });
  const { result } = await renderHook(() => useForm({
    initialValues, secret: ['password', 'repeat'], registration: 'password', passwordFirst: true,
    rules: values => ({
      username: [rules.required('Missing')],
      repeat: [rules.required('Missing'), value => value === values.password ? undefined : 'Mismatch'],
      password: [rules.required('Missing'), rules.password(10, 'Short')],
    }),
    onSubmit: submit,
  }));
  const field = (name: keyof typeof initialValues) => result.current.field(name);
  await act(async () => result.current.submit());
  expect(field('username').error).toBe('Missing');
  expect(field('password').error).toBeUndefined();
  await act(() => {
    field('username').onChange('river');
    field('password').onChange('ninechars');
    field('repeat').onChange('different');
  });
  await act(async () => result.current.submit());
  expect(field('password').error).toBe('Short');
  expect(field('repeat').error).toBeUndefined();
  await act(() => {
    field('password').onChange('TenLetters');
    field('repeat').onChange('different');
  });
  await act(async () => result.current.submit());
  expect(field('password').error).toBeUndefined();
  expect(field('repeat').error).toBe('Mismatch');
  expect(submit).not.toHaveBeenCalled();
  await act(() => {
    field('password').onChange('TenLetters');
    field('repeat').onChange('TenLetters');
  });
  field('code');
  await act(async () => result.current.submit());
  expect(submit).toHaveBeenCalledTimes(1);
  expect(field('code').error).toBe('Used');
});

test('password last asks about the invitation even when the password is empty', async () => {
  const initialValues = { code: 'used', password: '', repeat: 'secret value' };
  const submit = jest.fn(async (values: typeof initialValues) => {
    if (values.code === 'used') throw new ApiError('Used', 409, { code: 'Used' });
    throw new ApiError('Invalid input', 400, { password: 'Required' });
  });
  const { result } = await renderHook(() => useForm({
    initialValues, secret: ['password', 'repeat'], registration: 'password', passwordLast: true,
    rules: { password: [rules.required('Short'), rules.password(10, 'Short')] },
    onSubmit: submit,
  }));
  const field = (name: keyof typeof initialValues) => result.current.field(name);
  field('code');
  await act(async () => result.current.submit());
  expect(submit).toHaveBeenCalledWith({ code: 'used', password: '', repeat: '' });
  expect(field('code').error).toBe('Used');
  expect(field('password').error).toBeUndefined();
  await act(() => field('code').onChange('open'));
  field('password');
  await act(async () => result.current.submit());
  expect(field('password').error).toBe('Short');
  expect(submit).toHaveBeenLastCalledWith({ code: 'open', password: '', repeat: '' });
});

test('first error mode keeps checking all fields, showing one at a time in field order', async () => {
  const onSubmit = jest.fn(async () => {});
  const { result } = await renderHook(() => useForm<Values>({
    initialValues: { name: '', note: '' },
    rules: { name: [rules.required('Name?')], note: [rules.required('Note?')] },
    firstOnly: true,
    onSubmit,
  }));
  const errors = () => ['name', 'note'].map(name => result.current.field(name as keyof Values).error);
  await act(async () => result.current.submit());
  expect(errors()).toEqual(['Name?', undefined]);
  await act(() => result.current.field('name').onChange('Ann'));
  expect(errors()).toEqual([undefined, 'Note?']);
  await act(async () => result.current.submit());
  expect(onSubmit).not.toHaveBeenCalled();
  await act(() => result.current.field('note').onChange('Hello'));
  expect(errors()).toEqual([undefined, undefined]);
  await act(async () => result.current.submit());
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

test('failed registration clears both password boxes, preserves other entries and keeps the original error', async () => {
  const initialValues = { code: 'used', password: 'short', repeat: 'short' };
  const onSubmit = jest.fn(async () => { throw new ApiError('Used', 409, { code: 'Used' }); });
  const { result } = await renderHook(() => useForm({
    initialValues, secret: ['password', 'repeat'], registration: 'password', passwordFirst: true,
    rules: { password: [rules.required('Missing'), rules.password(10, 'Short')] },
    onSubmit,
  }));
  const field = (name: keyof typeof initialValues) => result.current.field(name);
  field('code');
  await act(async () => result.current.submit());
  expect(field('password').error).toBe('Short');
  expect(result.current.values).toEqual({ code: 'used', password: '', repeat: '' });
  expect(onSubmit).not.toHaveBeenCalled();
  await act(() => {
    field('password').onChange('TenLetters');
    field('repeat').onChange('TenLetters');
  });
  field('code');
  await act(async () => result.current.submit());
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(field('code').error).toBe('Used');
  expect(result.current.values).toEqual({ code: 'used', password: '', repeat: '' });
});

test('a second button also keeps a general refusal visible in first error mode', async () => {
  const { result } = await renderHook(() => useForm({
    initialValues: { title: 'Draft' }, firstOnly: true, onSubmit: async () => {},
  }));
  await act(async () => result.current.send(['title'], [], async () => {
    throw new ApiError('Closed', 409);
  }));
  expect(result.current.errors).toEqual(['Closed']);
  expect(alert).not.toHaveBeenCalled();
  await act(() => result.current.field('title').onChange('Next'));
  expect(result.current.errors).toBeUndefined();
});

test('first error mode preserves the option to load a newer version', async () => {
  const { result } = await renderHook(() => useForm({
    initialValues: { title: 'Draft' }, firstOnly: true, holds: ['book'],
    onSubmit: async () => { throw new ApiError('Changed', 409); },
  }));
  await act(async () => result.current.submit());
  expect(result.current.errors).toBeUndefined();
  expect(alert.mock.calls[0]?.[0]).toBe('Changed');
  expect(alert.mock.calls[0]?.[2]?.map(button => button.text)).toContain('Load latest');
});

test.each(['submit', 'button'])('a loaded search keeps submitted fields through identical refreshes via %s', async method => {
  const work = deferred();
  const { result, rerender } = await renderHook(({ data }: { data: { id: string; minutes: number } }) => {
    const form = useForm({
      initialValues: { minutes: String(data.minutes), note: '' },
      reinitializeOn: [data],
      onSubmit: async values => {
        await work.promise;
        form.reset({ minutes: values.minutes });
      },
    });
    return form;
  }, { initialProps: { data: { id: 'one', minutes: 60 } } });
  await act(async () => {
    result.current.field('minutes').onChange('90');
    result.current.field('note').onChange('temporary');
  });
  await act(async () => {
    if (method === 'submit') result.current.submit();
    else void result.current.send(['minutes'], [], async values => {
      await work.promise;
      result.current.reset({ minutes: values.minutes });
    });
  });
  await rerender({ data: { id: 'one', minutes: 60 } });
  await act(async () => work.resolve());
  expect(result.current.values).toEqual({ minutes: '90', note: '' });
  await rerender({ data: { id: 'one', minutes: 60 } });
  expect(result.current.values.minutes).toBe('90');
  await rerender({ data: { id: 'one', minutes: 45 } });
  expect(result.current.values.minutes).toBe('45');
  await act(async () => {
    result.current.field('minutes').onChange('75');
    result.current.submit();
  });
  await rerender({ data: { id: 'two', minutes: 45 } });
  expect(result.current.values.minutes).toBe('45');
});

test('a loaded search never keeps a submitted value for a different owner during a refresh', async () => {
  const work = deferred();
  const { result, rerender } = await renderHook(({ owner }: {owner: string}) => {
    const form = useForm({
      initialValues: { minutes: '60' },
      belongsTo: { minutes: owner },
      reinitializeOn: [{ minutes: 60 }],
      onSubmit: async values => {
        await work.promise;
        form.reset({ minutes: values.minutes });
      },
    });
    return form;
  }, { initialProps: { owner: 'first' } });
  await act(async () => {
    result.current.field('minutes').onChange('90');
    result.current.submit();
  });
  await rerender({ owner: 'second' });
  await act(async () => work.resolve());
  expect(result.current.values.minutes).toBe('60');
});

test('registration clears marked text after a refusal without changing what the server validates', async () => {
  const initialValues = { name: 'reader', invitation: ' code ', password: 'short' };
  const submit = jest.fn(async (_values: typeof initialValues) => {
    throw new ApiError('Used', 409, { invitation: 'Used' });
  });
  const { result } = await renderHook(() => useForm({
    initialValues, registration: 'password', secret: ['password'], exact: ['invitation'],
    clearOnFailure: ['invitation'], passwordLast: true,
    rules: { password: [rules.password(10, 'Short')] },
    onSubmit: submit,
  }));
  result.current.field('invitation');
  await act(async () => result.current.submit());
  expect(submit).toHaveBeenCalledWith({ name: 'reader', invitation: ' code ', password: '' });
  expect(result.current.values).toEqual({ name: 'reader', invitation: '', password: '' });
  expect(result.current.field('invitation').error).toBe('Used');
});

test('a registration refusal never clears a replacement invitation typed while waiting', async () => {
  const work = deferred();
  const { result } = await renderHook(() => useForm({
    initialValues: { invitation: 'old', password: 'long enough' },
    registration: 'password', secret: ['password'], clearOnFailure: ['invitation'],
    onSubmit: async () => { await work.promise; throw new ApiError('Used', 409, { invitation: 'Used' }); },
  }));
  await act(async () => result.current.submit());
  await act(() => result.current.field('invitation').onChange('new'));
  await act(async () => work.resolve());
  expect(result.current.values).toEqual({ invitation: 'new', password: '' });
});
