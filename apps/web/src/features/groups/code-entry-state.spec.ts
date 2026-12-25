import { describe, expect, it } from 'vitest';
import {
  initialCodeEntryState,
  transition,
  type CodeEntryEvent,
  type CodeEntryForm,
  type CodeEntryViewState,
} from './code-entry-state';

const code = `${'aB3-_'.repeat(8)}xyA`;
const groupId = '11111111-1111-4111-8111-111111111111';
const invitationId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const opened = { type: 'opened' } as const;
const typed = (value: string) => ({ type: 'changed', code: value }) as const;
const submit = (expectedVersion = 3) =>
  ({ type: 'submitted', groupId, expectedVersion }) as const;
const unknown = { type: 'result-unknown' } as const;
const dismiss = { type: 'dismissed' } as const;
const refused = (
  problem: 'conflict' | 'not-found' | 'rejected' | 'invalid-input',
) => ({ type: 'refused', problem }) as const;
const notSent = (reason: 'rate-limited' | 'session-unavailable') =>
  ({ type: 'not-sent', reason }) as const;
const run = (
  events: CodeEntryEvent[],
  from: CodeEntryViewState = initialCodeEntryState,
) => events.reduce(transition, from);
const form = (state: CodeEntryViewState): CodeEntryForm => {
  if (state.dialog === null || state.dialog.phase === 'done')
    throw new Error('入力中ではない');
  return state.dialog;
};
const sending = [opened, typed(code), submit()];
const uncertain = [...sending, unknown];

describe('コード入力の状態遷移: 入力と検証', () => {
  it('開くと空の入力から始め、前の案内を消す', () => {
    const state = run([opened], { dialog: null, notice: 'maybe-invited' });
    expect(state).toEqual({
      notice: 'none',
      dialog: {
        phase: 'editing',
        code: '',
        touched: false,
        fieldError: 'none',
        problem: 'none',
        request: null,
        uncertain: false,
        abandoned: false,
      },
    });
    expect(run([opened], state)).toBe(state);
  });

  it('最初の送信までは、入力の途中を誤りとして扱わない', () => {
    expect(form(run([opened, typed('a')]))).toMatchObject({
      code: 'a',
      touched: false,
      fieldError: 'none',
    });
  });

  it.each([
    ['', 'empty'],
    ['  ', 'empty'],
    ['short', 'malformed'],
  ])(
    '誤った入力（%j）は送らず、項目のErrorと要約を持つ',
    (value, fieldError) => {
      expect(form(run([opened, typed(value), submit()]))).toMatchObject({
        phase: 'editing',
        code: value,
        touched: true,
        fieldError,
        problem: 'invalid-input',
        request: null,
      });
    },
  );

  it('誤りの後は入力のたびに検証し、直れば項目のErrorと要約を消す', () => {
    const invalid = run([opened, submit()]);
    expect(form(run([typed('x')], invalid))).toMatchObject({
      fieldError: 'malformed',
      problem: 'invalid-input',
    });
    expect(form(run([typed(code)], invalid))).toMatchObject({
      fieldError: 'none',
      problem: 'none',
    });
  });

  it('送信で、前後の空白を除いたコードと版を固定する', () => {
    expect(form(run([opened, typed(` ${code}\n`), submit()]))).toMatchObject({
      phase: 'submitting',
      problem: 'none',
      request: { code, groupId, expectedVersion: 3 },
    });
  });
});

describe('コード入力の状態遷移: 結果', () => {
  it('成功したらコードを消し、照合番号に使う招待だけを持つ', () => {
    const state = run([...sending, { type: 'invited', invitationId }]);
    expect(state.dialog).toEqual({ phase: 'done', invitationId });
    expect(JSON.stringify(state)).not.toContain(code);
    expect(run([dismiss], state)).toEqual(initialCodeEntryState);
  });

  it.each(['conflict', 'not-found', 'rejected'] as const)(
    '%sでは入力を残して編集へ戻し、入力を変えたら案内を消す',
    (problem) => {
      const state = run([...sending, refused(problem)]);
      expect(form(state)).toMatchObject({
        phase: 'editing',
        code,
        problem,
        request: null,
        abandoned: false,
      });
      expect(form(run([typed(`${code} `)], state)).problem).toBe('none');
      expect(run([dismiss], state).notice).toBe('none');
    },
  );

  it('ServerのINVALID_INPUTを、招待コードの項目のErrorにする', () => {
    expect(form(run([...sending, refused('invalid-input')]))).toMatchObject({
      phase: 'editing',
      touched: true,
      fieldError: 'malformed',
      problem: 'invalid-input',
    });
  });

  it.each(['rate-limited', 'session-unavailable'] as const)(
    '一度も送っていない操作が%sで止まったら、編集へ戻す',
    (reason) => {
      expect(form(run([...sending, notSent(reason)]))).toMatchObject({
        phase: 'editing',
        problem: reason,
        request: null,
      });
    },
  );
});

describe('コード入力の状態遷移: 結果不明', () => {
  it('入力を固定し、再試行では新しい版が渡されても最初の値を使う', () => {
    const state = run(uncertain);
    expect(form(state)).toMatchObject({
      phase: 'retry',
      problem: 'unknown',
      uncertain: true,
    });
    expect(run([typed('x')], state)).toBe(state);
    expect(form(run([submit(9)], state))).toMatchObject({
      phase: 'submitting',
      request: { code, groupId, expectedVersion: 3 },
    });
  });

  it('再試行が送る前に止まっても、入力の固定を保つ', () => {
    expect(
      form(run([...uncertain, submit(), notSent('rate-limited')])),
    ).toMatchObject({
      phase: 'retry',
      problem: 'rate-limited',
      uncertain: true,
      request: { code, expectedVersion: 3 },
    });
  });

  it('Cancelでは入力を残して編集へ戻し、もう一度のCancelで閉じても可能性の案内を残す', () => {
    const state = run([...uncertain, dismiss]);
    expect(form(state)).toMatchObject({
      phase: 'editing',
      code,
      problem: 'maybe-invited',
      request: null,
      uncertain: false,
      abandoned: true,
    });
    expect(run([dismiss], state)).toEqual({
      dialog: null,
      notice: 'maybe-invited',
    });
  });

  it.each(['rejected', 'invalid-input'] as const)(
    '再試行が%sなら、前の送信の可能性の案内を残す',
    (problem) => {
      const state = run([...uncertain, submit(), refused(problem)]);
      expect(form(state)).toMatchObject({
        phase: 'editing',
        problem: 'maybe-invited',
        abandoned: true,
      });
      expect(run([dismiss], state).notice).toBe('maybe-invited');
    },
  );

  it.each(['conflict', 'not-found'] as const)(
    '再試行の%sは、前の送信も成立していなかった確定結果として扱う',
    (problem) => {
      expect(
        form(run([...uncertain, submit(), refused(problem)])),
      ).toMatchObject({ problem, abandoned: false });
    },
  );

  it('放棄した操作の後に別の操作が確定しても、閉じた後に可能性の案内を残す', () => {
    const next = run([...uncertain, dismiss, submit(4), refused('not-found')]);
    expect(form(next).problem).toBe('not-found');
    expect(run([dismiss], next).notice).toBe('maybe-invited');
  });
});

describe('コード入力の状態遷移: 終了', () => {
  it('送信中は、入力・送信・Cancelを受け付けない', () => {
    const state = run(sending);
    for (const event of [typed('x'), submit(), dismiss])
      expect(transition(state, event)).toBe(state);
  });

  it.each<[string, CodeEntryEvent[], CodeEntryViewState['notice']]>([
    ['入力中', [opened, typed(code)], 'none'],
    ['送信中', sending, 'maybe-invited'],
    ['結果不明', uncertain, 'maybe-invited'],
    ['結果不明のCancel後', [...uncertain, dismiss], 'maybe-invited'],
    ['成功後', [...sending, { type: 'invited', invitationId }], 'none'],
  ])('%sに画面を離れたら、コードを消して閉じる', (_, events, notice) => {
    expect(run([...events, { type: 'concealed' }])).toEqual({
      dialog: null,
      notice,
    });
  });

  it('編集中に招待できなくなったと分かれば閉じ、結果の確定前と成功後は閉じない', () => {
    const event = { type: 'not-invitable' } as const;
    expect(run([opened, typed(code), event])).toEqual({
      dialog: null,
      notice: 'not-invitable',
    });
    for (const events of [
      sending,
      uncertain,
      [...sending, { type: 'invited', invitationId } as const],
    ]) {
      const state = run(events);
      expect(transition(state, event)).toBe(state);
    }
  });

  it('閉じた後に届いた結果と入力を無視する', () => {
    for (const event of [
      typed(code),
      submit(),
      unknown,
      dismiss,
      refused('conflict'),
      notSent('rate-limited'),
      { type: 'invited', invitationId } as const,
      { type: 'not-invitable' } as const,
      { type: 'concealed' } as const,
    ])
      expect(transition(initialCodeEntryState, event)).toBe(
        initialCodeEntryState,
      );
  });

  it('案内を消す', () => {
    expect(
      run([{ type: 'notice-cleared' }], {
        dialog: null,
        notice: 'maybe-invited',
      }),
    ).toEqual(initialCodeEntryState);
  });
});
