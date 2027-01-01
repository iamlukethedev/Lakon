import { act, renderHook } from '@testing-library/react-native';
import { minLength } from '../src/lakon/pure';
import { rules, useForm } from '../src/ui';

test('a rejected blank draft stays editable while both buttons validate and send trimmed text', async () => {
  const send = jest.fn();
  const { result } = await renderHook(() =>
    useForm({
      initialValues: { body: '' },
      rules: { body: [rules.required('Enter a reply')] }, onSubmit: send,
    }),
  );
  await act(() => result.current.field('body').onChange('   '));
  await act(async () => result.current.submit());
  expect(result.current.values.body).toBe('   ');
  expect(result.current.field('body').error).toBe('Enter a reply');
  await act(async () => result.current.send(['body'], ['body'], send));
  expect(result.current.values.body).toBe('   ');
  expect(result.current.field('body').error).toBe('Enter a reply');
  expect(send).not.toHaveBeenCalled();
  await act(() => result.current.field('body').onChange('  Hello  '));
  await act(async () => result.current.submit());
  expect(send.mock.calls[0][0]).toEqual({ body: 'Hello' });
});

test('exact text retains spaces while ordinary text is trimmed', async () => {
  const send = jest.fn();
  const { result } = await renderHook(() =>
    useForm({ initialValues: { code: ' pad ', name: ' trim ' }, exact: ['code'], onSubmit: send }),
  );
  await act(async () => result.current.submit());
  expect(send.mock.calls[0][0]).toEqual({ code: ' pad ', name: 'trim' });
});

test('all-space exact text is still blank, and length limits count surrounding spaces', async () => {
  const send = jest.fn();
  const { result } = await renderHook(() =>
    useForm({ initialValues: { code: '  ' }, exact: ['code'], onSubmit: send }),
  );
  await act(async () => result.current.submit());
  expect(send.mock.calls[0][0].code).toBe('');
  expect(minLength(3, true)(' x ')).toBeUndefined();
  expect(rules.maxLength(2, true)(' x ')).toBeDefined();
});

test('a rejected exact field retains every space on either submit button', async () => {
  const send = jest.fn();
  const { result } = await renderHook(() =>
    useForm({
      initialValues: { code: '   ', name: ' trim ' },
      exact: ['code'], rules: { code: [rules.required('Enter code')] }, onSubmit: send,
    }),
  );
  await act(async () => result.current.submit());
  expect(result.current.values).toEqual({ code: '   ', name: 'trim' });
  expect(result.current.field('code').error).toBe('Enter code');
  await act(async () => result.current.send(['code'], ['code'], send));
  expect(result.current.values.code).toBe('   ');
  expect(result.current.field('code').error).toBe('Enter code');
  expect(send).not.toHaveBeenCalled();
});
