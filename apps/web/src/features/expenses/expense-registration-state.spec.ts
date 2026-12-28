import { describe, expect, it } from 'vitest';
import {
  initialRegistrationState,
  isUnsettled,
  transition,
  type ExpenseRegistrationEvent,
  type ExpenseRegistrationViewState,
} from './expense-registration-state';

const today = '2026-12-28';
const me = { participantId: 'p1', joinOrder: 1, isMe: true, isOwner: true };
const other = {
  participantId: 'p2',
  joinOrder: 2,
  isMe: false,
  isOwner: false,
};
const third = { ...other, participantId: 'p3', joinOrder: 3 };
const initial = initialRegistrationState([me, other], today);
const run = (
  events: ExpenseRegistrationEvent[],
  from: ExpenseRegistrationViewState = initial,
) => events.reduce(transition, from);
const enter = {
  type: 'changed',
  patch: { amount: '1200', description: ' 合成 ' },
} as const;
const submit = { type: 'submitted', today } as const;
const unknown = { type: 'result-unknown' } as const;
const submitting = run([enter, submit]);
const retry = run([enter, submit, unknown]);

describe('支出の登録の状態遷移', () => {
  it('誤りは送ろうとしてから示し、直せば消える', () => {
    const typing = run([{ type: 'changed', patch: { amount: 'x' } }]);
    expect(typing).toMatchObject({ errors: {}, problem: 'none' });
    const invalid = run([submit], typing);
    expect(invalid).toMatchObject({
      phase: 'editing',
      errors: { amount: 'invalid' },
      problem: 'invalid-form',
      request: null,
    });
    expect(
      run([{ type: 'changed', patch: { amount: '1' } }], invalid),
    ).toMatchObject({ errors: {}, problem: 'none' });
  });

  it('送る内容を最初の送信で固定し、送信中と結果不明の間は編集を受け付けない', () => {
    expect(submitting).toMatchObject({
      phase: 'submitting',
      request: { amount: 1200, description: '合成' },
    });
    for (const state of [submitting, retry])
      expect(run([{ type: 'changed', patch: { amount: '9' } }], state)).toBe(
        state,
      );
    expect(run([submit], submitting)).toBe(submitting);
    const again = run([{ ...submit, today: '2026-12-29' }], retry);
    expect(again).toMatchObject({ phase: 'submitting', uncertain: true });
    expect(again.request).toBe(retry.request);
  });

  it('離脱の警告は、送信中と結果不明の間だけ要る', () => {
    expect(isUnsettled(submitting)).toBe(true);
    expect(isUnsettled(retry)).toBe(true);
    for (const state of [
      initial,
      run([{ type: 'registered' }], submitting),
      run([{ type: 'stopped', reason: 'signed-out' }], submitting),
    ])
      expect(isUnsettled(state)).toBe(false);
  });

  it.each([
    'session-unavailable',
    'rate-limited',
    'rejected',
    'signed-out',
    'actor-changed',
    'not-visible',
    'not-active',
  ] as const)(
    '結果不明の後に%sで止まっても、固定したまま再試行だけを残す',
    (reason) => {
      const stopped = run([submit, { type: 'stopped', reason }], retry);
      expect(stopped).toMatchObject({
        phase: 'retry',
        uncertain: true,
        problem: reason,
      });
      expect(stopped.request).toBe(retry.request);
    },
  );

  it.each(['session-unavailable', 'rate-limited', 'rejected'] as const)(
    '最初の送信が%sで止まったら、入力を残して編集へ戻す',
    (reason) => {
      expect(run([{ type: 'stopped', reason }], submitting)).toMatchObject({
        phase: 'editing',
        problem: reason,
        request: null,
        values: { amount: '1200' },
      });
    },
  );

  it.each([
    ['signed-out', 'redirecting'],
    ['actor-changed', 'actor-changed'],
    ['not-visible', 'not-visible'],
    ['not-active', 'not-active'],
  ] as const)('最初の送信が%sで止まったら、画面を%sにする', (reason, phase) => {
    expect(run([{ type: 'stopped', reason }], submitting).phase).toBe(phase);
  });

  it.each([
    'conflict',
    'not-found',
    'operation-mismatch',
    'invalid-input',
  ] as const)(
    '%sは結果不明の後でも確定とし、入力を残して編集へ戻す',
    (problem) => {
      for (const from of [submitting, run([submit], retry)])
        expect(run([{ type: 'refused', problem }], from)).toMatchObject({
          phase: 'editing',
          problem,
          request: null,
          uncertain: false,
          values: { amount: '1200' },
        });
    },
  );

  it('参加者が変わったら、割合だけを初期値へ戻し、抜けた支払者は未選択にする', () => {
    const conflicted = run([
      enter,
      { type: 'changed', patch: { payerParticipantId: 'p2' } },
      submit,
      { type: 'refused', problem: 'conflict' },
      { type: 'refreshing' },
    ]);
    expect(run([submit], conflicted)).toBe(conflicted);
    expect(
      run(
        [{ type: 'refreshed', participants: [me, other, third] }],
        conflicted,
      ),
    ).toMatchObject({
      refresh: 'idle',
      problem: 'conflict',
      errors: {},
      values: {
        amount: '1200',
        description: ' 合成 ',
        occurredOn: today,
        payerParticipantId: 'p2',
        percentages: { p1: '', p2: '', p3: '' },
      },
    });
    expect(
      run([{ type: 'refreshed', participants: [me, third] }], conflicted)
        .values,
    ).toMatchObject({
      payerParticipantId: '',
      percentages: { p1: '50', p3: '50' },
    });
  });

  it('参加者を取り直せない間は送らない', () => {
    const failed = run([
      { type: 'refreshing' },
      { type: 'refresh-failed' },
      enter,
    ]);
    expect(failed.refresh).toBe('failed');
    expect(run([submit], failed)).toBe(failed);
  });

  it('取り直しの間は編集を受け付けず、失敗の後に編集しても、割合を戻したことを案内する', () => {
    const running = run([
      enter,
      submit,
      { type: 'refused', problem: 'conflict' },
      { type: 'refreshing' },
    ]);
    expect(run([{ type: 'changed', patch: { amount: '9' } }], running)).toBe(
      running,
    );
    const refreshed = run(
      [
        { type: 'refresh-failed' },
        { type: 'changed', patch: { amount: '9' } },
        { type: 'refreshing' },
        { type: 'refreshed', participants: [me, other] },
      ],
      running,
    );
    expect(refreshed.values.amount).toBe('9');
    expect(refreshed.problem).toBe('conflict');
  });

  it('完了の後は、続けて登録するときだけ初期値へ戻す', () => {
    const done = run([{ type: 'registered' }], submitting);
    expect(done.phase).toBe('done');
    expect(run([enter, submit, unknown], done)).toBe(done);
    expect(run([{ type: 'restarted', today: '2026-12-29' }], done)).toEqual(
      initialRegistrationState([me, other], '2026-12-29'),
    );
    expect(run([{ type: 'restarted', today }], retry)).toBe(retry);
  });
});
