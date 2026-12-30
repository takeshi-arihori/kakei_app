import { describe, expect, it } from 'vitest';

import { GroupExpense } from '../../domain/group-expense.js';
import type { ExpenseChangeMembership } from '../expense-change-membership-port.js';
import type {
  ExpenseChangeDecision,
  ExpenseChangeOperation,
  ExpenseChangeScope,
  ExpenseChangeStore,
} from '../expense-change-store.js';
import type {
  ExpenseRegistration,
  ExpenseRegistrationOutcome,
  ExpenseRegistrationReplay,
} from '../expense-registration-store.js';
import {
  ChangeManualExpenseApplicationError,
  ChangeManualExpenseService,
  type CancelManualExpenseCommand,
  type CorrectManualExpenseCommand,
} from './change-manual-expense.js';

const groupId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';
const expenseId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const registrant = 'registrant-sample';
const owner = 'owner-sample';
const registeredAt = '2026-12-20T00:00:00.000Z';
const changedAt = '2026-12-25T03:04:05.678Z';

type FakeQuery = Readonly<{ transaction: number }>;

const missing: ExpenseRegistrationReplay = { kind: 'Missing' };
const replayed: ExpenseRegistrationReplay = { kind: 'Replayed', expenseId };
const mismatch: ExpenseRegistrationReplay = { kind: 'Mismatch' };
const notAvailable: ExpenseChangeMembership = { kind: 'NotAvailable' };
const member = (isCurrentOwner = false): ExpenseChangeMembership => ({
  kind: 'Confirmed',
  participantId: 'participant-9',
  joinOrder: 9,
  isCurrentOwner,
});

const registered = (
  overrides: Partial<Parameters<typeof GroupExpense.register>[0]> = {},
): GroupExpense =>
  GroupExpense.register({
    id: expenseId,
    groupId,
    sourceOwnerSubject: registrant,
    occurredOn: '2026-12-19',
    amount: 1000,
    description: '架空の食材',
    payerParticipantId: 'participant-1',
    participants: [
      { participantId: 'participant-1', joinOrder: 1, percentage: 50 },
      { participantId: 'participant-2', joinOrder: 2, percentage: 50 },
    ],
    ...overrides,
  });

const domainActor = {
  subject: registrant,
  participantId: 'participant-1',
  joinOrder: 1,
  isCurrentOwner: false,
};
const cancelled = (): GroupExpense =>
  registered().cancelBeforeSettlement({
    expectedVersion: 1,
    actor: domainActor,
    at: new Date(registeredAt),
    reason: null,
  });
const correctedTimes = (times: number): GroupExpense => {
  let expense = registered();
  for (let version = 1; version <= times; version += 1) {
    expense = expense.correctBeforeSettlement({
      expectedVersion: version,
      actor: domainActor,
      at: new Date(registeredAt),
      reason: null,
      occurredOn: '2026-12-19',
      amount: 1000 + version,
      description: null,
      payerParticipantId: 'participant-1',
      percentages: [
        { participantId: 'participant-1', percentage: 50 },
        { participantId: 'participant-2', percentage: 50 },
      ],
    });
  }
  return expense;
};

type Scenario = {
  /** Transactionごとの再送照合の結果。Transactionの中で呼ばれた順に返す。 */
  replays?: readonly (readonly (ExpenseRegistrationReplay | Error)[])[];
  membership?: ExpenseChangeMembership | Error;
  prepareFails?: boolean;
  /** そのGroupの支出。`null`は、そのGroupにないこと。 */
  expense?: GroupExpense | null;
  lockFails?: boolean;
  restoreFails?: boolean;
  /** 最初のTransactionの保存の結果。 */
  commit?: 'ok' | 'duplicate' | Error;
  now?: () => Date;
};

const setup = (scenario: Scenario = {}) => {
  const calls: string[] = [];
  const operations: ExpenseChangeOperation[] = [];
  const saved: ExpenseRegistration[] = [];
  const prepared: unknown[] = [];
  const lent: FakeQuery[] = [];
  const opened: FakeQuery[] = [];
  const { expense = registered() } = scenario;

  const store: ExpenseChangeStore<FakeQuery> = {
    async transact<Result>(
      operation: ExpenseChangeOperation,
      decide: (
        scope: ExpenseChangeScope<FakeQuery>,
      ) => Promise<ExpenseChangeDecision<Result>>,
    ): Promise<ExpenseRegistrationOutcome<Result>> {
      const index = opened.length;
      const query = Object.freeze({ transaction: index });
      opened.push(query);
      operations.push(operation);
      calls.push('begin');
      const replays = [...(scenario.replays?.[index] ?? [])];
      const decision = await decide({
        query,
        findReplay: () => {
          calls.push('replay');
          const next = replays.shift() ?? missing;
          return next instanceof Error
            ? Promise.reject(next)
            : Promise.resolve(next);
        },
        lockExpense: () => {
          calls.push('lock');
          if (scenario.lockFails) return Promise.reject(new Error(registrant));
          return Promise.resolve(
            expense && {
              restore: () => {
                calls.push('restore');
                return scenario.restoreFails
                  ? Promise.reject(new Error(registrant))
                  : Promise.resolve({ expense, registeredAt });
              },
            },
          );
        },
      });
      if (decision.kind === 'Rollback') {
        calls.push('rollback');
        return { kind: 'Completed', result: decision.result };
      }
      calls.push('save');
      if (scenario.commit instanceof Error) throw scenario.commit;
      if (scenario.commit === 'duplicate')
        return { kind: 'DuplicateOperation' };
      saved.push(decision.registration);
      return { kind: 'Completed', result: decision.result };
    },
  };

  const service = new ChangeManualExpenseService<FakeQuery>(
    store,
    {
      prepare(input) {
        calls.push('prepare');
        prepared.push(input);
        if (scenario.prepareFails) return Promise.reject(new Error(registrant));
        return Promise.resolve({
          confirm: (query) => {
            calls.push('confirm');
            lent.push(query);
            const result = scenario.membership ?? member();
            return result instanceof Error
              ? Promise.reject(result)
              : Promise.resolve(result);
          },
        });
      },
    },
    {
      now:
        scenario.now ??
        (() => {
          calls.push('clock');
          return new Date(changedAt);
        }),
    },
  );
  return { service, calls, operations, saved, prepared, lent, opened };
};

const correction = (
  overrides: Partial<CorrectManualExpenseCommand> = {},
): CorrectManualExpenseCommand => ({
  actorSubject: registrant,
  groupId,
  expenseId,
  operationId,
  expectedVersion: 1,
  occurredOn: '2026-12-24',
  amount: 2001,
  description: '架空の日用品',
  payerParticipantId: 'participant-2',
  allocations: [
    { participantId: 'participant-1', percentage: 30 },
    { participantId: 'participant-2', percentage: 70 },
  ],
  reason: '金額の誤り',
  ...overrides,
});

const cancellation = (
  overrides: Partial<CancelManualExpenseCommand> = {},
): CancelManualExpenseCommand => ({
  actorSubject: registrant,
  groupId,
  expenseId,
  operationId,
  expectedVersion: 1,
  reason: '二重登録',
  ...overrides,
});

type Common = Partial<CancelManualExpenseCommand>;
type Service = ChangeManualExpenseService<FakeQuery>;
/** 訂正と取消で共通の契約を、同じ条件で両方に確かめる。 */
const both = [
  ['訂正', (s: Service, o: Common = {}) => s.correct(correction(o))],
  ['取消', (s: Service, o: Common = {}) => s.cancel(cancellation(o))],
] as const;

const failureOf = async (
  promise: Promise<unknown>,
): Promise<ChangeManualExpenseApplicationError> => {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ChangeManualExpenseApplicationError);
  return error as ChangeManualExpenseApplicationError;
};

describe('ChangeManualExpenseService', () => {
  describe('成立（RC-POST-1）', () => {
    it('訂正は全項目を置き換え、履歴と登録時刻を保って保存する', async () => {
      const { service, saved } = setup();

      await expect(service.correct(correction())).resolves.toEqual({
        expenseId,
      });

      expect(saved).toHaveLength(1);
      expect(saved[0].registeredAt).toBe(registeredAt);
      const { expense } = saved[0];
      expect(expense.version).toBe(2);
      expect(expense.status).toBe('Registered');
      const now = expense.snapshot();
      expect(now.occurredOn.value).toBe('2026-12-24');
      expect(now.total.amount).toBe(2001);
      expect(now.description?.value).toBe('架空の日用品');
      expect(now.payerParticipantId).toBe('participant-2');
      expect(
        now.allocations.map((a) => [a.percentage, a.burden.amount]),
      ).toEqual([
        [30, 600],
        [70, 1401],
      ]);
      expect(expense.preSettlementRevisions).toEqual([
        expect.objectContaining({
          kind: 'Corrected',
          actorSubject: registrant,
          actorParticipantId: 'participant-9',
          actorJoinOrder: 9,
          at: changedAt,
          reason: '金額の誤り',
        }),
      ]);
    });

    it('取消は内容を残し、状態と履歴を変えて保存する', async () => {
      const { service, saved } = setup();

      await expect(service.cancel(cancellation())).resolves.toEqual({
        expenseId,
      });

      expect(saved).toHaveLength(1);
      expect(saved[0].registeredAt).toBe(registeredAt);
      const { expense } = saved[0];
      expect([expense.version, expense.status]).toEqual([2, 'Cancelled']);
      expect(expense.snapshot()).toEqual(registered().snapshot());
      expect(expense.preSettlementRevisions).toEqual([
        expect.objectContaining({
          kind: 'Cancelled',
          actorSubject: registrant,
          actorParticipantId: 'participant-9',
          actorJoinOrder: 9,
          at: changedAt,
          reason: '二重登録',
        }),
      ]);
    });

    it.each(both)(
      '登録者でない現在のOwnerも%sできる',
      async (_name, change) => {
        const { service, saved } = setup({ membership: member(true) });

        await change(service, { actorSubject: owner });

        expect(saved[0].expense.preSettlementRevisions[0].actorSubject).toBe(
          owner,
        );
        expect(saved[0].expense.snapshot().sourceOwnerSubject).toBe(registrant);
      },
    );

    it('待機中に呼出し側が入力を書き換えても、検査した内容で保存する', async () => {
      const { service, saved } = setup();
      const input = correction();
      const allocations = input.allocations as {
        participantId: string;
        percentage: number;
      }[];

      const correcting = service.correct(input);
      Object.assign(input, { amount: 9, reason: '別の理由' });
      allocations[0].percentage = 100;
      allocations.pop();
      await correcting;

      const { expense } = saved[0];
      expect(expense.snapshot().total.amount).toBe(2001);
      expect(expense.snapshot().allocations.map((a) => a.percentage)).toEqual([
        30, 70,
      ]);
      expect(expense.preSettlementRevisions[0].reason).toBe('金額の誤り');
    });
  });

  describe('判定順（RC-INV-1）', () => {
    it.each(both)(
      '%sは、再送・在籍・行の固定・再送・復号の順に確かめ、時刻を決めて保存する',
      async (name, change) => {
        const { service, calls } = setup();

        await change(service);

        expect(calls).toEqual([
          ...(name === '訂正' ? ['clock'] : []), // 発生日の上限を調べる入力検査
          'prepare',
          'begin',
          'replay',
          'confirm',
          'lock',
          'replay',
          'restore',
          'clock', // 操作時刻
          'save',
        ]);
      },
    );

    it('在籍確認へ操作者とGroupだけを渡し、開いたTransactionの能力をそのまま貸す', async () => {
      const { service, prepared, lent, opened } = setup();

      await service.cancel(cancellation());

      expect(prepared).toEqual([{ groupId, actorSubject: registrant }]);
      expect(lent).toHaveLength(1);
      expect(lent[0]).toBe(opened[0]);
    });
  });

  describe('入力検査（RC-PRE-1〜3）', () => {
    const invalidCommon: readonly (readonly [string, Common])[] = [
      ['groupIdがUUIDv4でない', { groupId: 'group-1' }],
      ['expenseIdがUUIDv4でない', { expenseId: 'expense-1' }],
      [
        'expenseIdが大文字',
        { expenseId: 'AAAAAAAA-3333-4333-8333-333333333333' },
      ],
      ['operationIdの後に改行がある', { operationId: `${operationId}\n` }],
      ['期待する版が0', { expectedVersion: 0 }],
      ['期待する版が小数', { expectedVersion: 1.5 }],
      ['期待する版が上限を超える', { expectedVersion: 2_147_483_648 }],
      ['理由が空文字', { reason: '' }],
      ['理由の前後に空白がある', { reason: ' 誤り' }],
      ['理由に改行がある', { reason: '誤\nり' }],
      ['理由が51文字', { reason: 'あ'.repeat(51) }],
    ];
    const cases = both.flatMap(([name, change]) =>
      invalidCommon.map(
        ([condition, overrides]) =>
          [
            `${name}で${condition}`,
            (s: Service) => change(s, overrides),
          ] as const,
      ),
    );
    const invalidContent: readonly (readonly [
      string,
      Partial<CorrectManualExpenseCommand>,
    ])[] = [
      ['金額が0', { amount: 0 }],
      ['金額が小数', { amount: 1.5 }],
      ['金額が上限を超える', { amount: 2_147_483_648 }],
      ['発生日が実在しない', { occurredOn: '2026-02-29' }],
      ['発生日が翌日', { occurredOn: '2026-12-26' }],
      ['内容が空文字', { description: '' }],
      ['割合の対象がいない', { allocations: [] }],
      [
        '割合の合計が100%でない',
        { allocations: [{ participantId: 'participant-2', percentage: 90 }] },
      ],
      ['実支払者が割合の対象にいない', { payerParticipantId: 'p3' }],
    ];

    it.each([
      ...cases,
      ...invalidContent.map(
        ([condition, overrides]) =>
          [
            `訂正で${condition}`,
            (s: Service) => s.correct(correction(overrides)),
          ] as const,
      ),
    ])('%sなら、Portを呼ばずに拒否する', async (_name, change) => {
      const { service, calls } = setup();

      const error = await failureOf(change(service));

      expect(error.code).toBe('INVALID_INPUT');
      expect(calls.filter((call) => call !== 'clock')).toEqual([]);
    });

    it.each<readonly [string, Partial<CorrectManualExpenseCommand>]>([
      ['金額の下限', { amount: 1 }],
      ['金額の上限', { amount: 2_147_483_647 }],
      ['今日の発生日', { occurredOn: '2026-12-25' }],
      ['内容なし', { description: null }],
      ['50文字の理由', { reason: 'あ'.repeat(50) }],
      ['理由なし（null）', { reason: null }],
      ['理由なし（省略）', { reason: undefined }],
    ])('訂正は%sを受け付ける', async (_name, overrides) => {
      const { service, saved } = setup();

      await service.correct(correction(overrides));

      expect(saved).toHaveLength(1);
    });

    it('発生日の上限は、Asia/Tokyoの暦日で決める', async () => {
      const at = (now: string) =>
        setup({ now: () => new Date(now) }).service.correct(
          correction({ occurredOn: '2026-12-25' }),
        );

      await expect(at('2026-12-24T15:00:00.000Z')).resolves.toBeDefined();
      expect((await failureOf(at('2026-12-24T14:59:59.999Z'))).code).toBe(
        'INVALID_INPUT',
      );
    });

    it('取消は、期待する版の上限と理由なしを受け付ける', async () => {
      const { service } = setup();

      // 形式は正しいので、版の違いとして断る。
      const error = await failureOf(
        service.cancel(
          cancellation({ expectedVersion: 2_147_483_647, reason: undefined }),
        ),
      );

      expect(error.code).toBe('CONFLICT');
    });
  });

  describe('資格（RC-FAIL-1）', () => {
    it.each(both)(
      '登録者でもOwnerでもないActive参加者の%sは、在籍しない人・ない支出と同じ失敗にする',
      async (_name, change) => {
        const unauthorized = setup();
        const outsider = setup({ membership: notAvailable });
        const absent = setup({ expense: null });

        const errors = [
          await failureOf(
            change(unauthorized.service, { actorSubject: 'other-member' }),
          ),
          await failureOf(change(outsider.service)),
          await failureOf(change(absent.service)),
        ];

        for (const error of errors) {
          expect(error.code).toBe('NOT_FOUND');
          expect(error.message).toBe(errors[0].message);
        }
        for (const { saved, calls } of [unauthorized, outsider, absent]) {
          expect(saved).toEqual([]);
          expect(calls.at(-1)).toBe('rollback');
        }
        // 在籍を確認できなければ、支出の行に触れない。
        expect(outsider.calls).not.toContain('lock');
        expect(absent.calls).not.toContain('restore');
      },
    );

    it.each<readonly [string, GroupExpense, number]>([
      ['版が進んだ', correctedTimes(1), 1],
      ['取消済みの', cancelled(), 2],
    ])(
      '%s支出でも、資格がなければNOT_FOUNDにする',
      async (_name, expense, expectedVersion) => {
        for (const [, change] of both) {
          const { service } = setup({ expense });

          const error = await failureOf(
            change(service, { actorSubject: 'other-member', expectedVersion }),
          );

          expect(error.code).toBe('NOT_FOUND');
        }
      },
    );

    it('資格がなければ、内容の違反があってもNOT_FOUNDにする', async () => {
      const { service } = setup();

      const error = await failureOf(
        service.correct(
          correction({
            actorSubject: 'other-member',
            payerParticipantId: 'p3',
            allocations: [{ participantId: 'p3', percentage: 100 }],
          }),
        ),
      );

      expect(error.code).toBe('NOT_FOUND');
    });
  });

  describe('競合（RC-FAIL-2）', () => {
    it.each(both)(
      '%sは、版の不一致と取消済みをCONFLICTにして保存しない',
      async (_name, change) => {
        const stale = setup({ expense: correctedTimes(1) });
        const done = setup({ expense: cancelled() });

        expect((await failureOf(change(stale.service))).code).toBe('CONFLICT');
        expect(
          (await failureOf(change(done.service, { expectedVersion: 2 }))).code,
        ).toBe('CONFLICT');
        expect([...stale.saved, ...done.saved]).toEqual([]);
      },
    );

    it('訂正の上限に達した支出は、訂正をCONFLICTにし、取消は受け付ける', async () => {
      const expense = correctedTimes(50);
      const correcting = setup({ expense });
      const cancelling = setup({ expense });

      const error = await failureOf(
        correcting.service.correct(correction({ expectedVersion: 51 })),
      );
      await cancelling.service.cancel(cancellation({ expectedVersion: 51 }));

      expect(error.code).toBe('CONFLICT');
      expect(cancelling.saved[0].expense.version).toBe(52);
    });
  });

  describe('内容（RC-FAIL-3）', () => {
    const changedParticipants = {
      allocations: [
        { participantId: 'participant-2', percentage: 50 },
        { participantId: 'participant-9', percentage: 50 },
      ],
    };

    it.each<readonly [string, Partial<CorrectManualExpenseCommand>]>([
      ['割合の対象が登録時の参加者と違う', changedParticipants],
      [
        '割合の対象が登録時の参加者より少ない',
        { allocations: [{ participantId: 'participant-2', percentage: 100 }] },
      ],
      [
        '理由のほかに何も変わらない',
        {
          occurredOn: '2026-12-19',
          amount: 1000,
          description: '架空の食材',
          payerParticipantId: 'participant-1',
          allocations: [
            { participantId: 'participant-2', percentage: 50 },
            { participantId: 'participant-1', percentage: 50 },
          ],
        },
      ],
    ])('%s訂正は、INVALID_INPUTにして保存しない', async (_name, overrides) => {
      const { service, saved, calls } = setup();

      const error = await failureOf(service.correct(correction(overrides)));

      expect(error.code).toBe('INVALID_INPUT');
      expect(calls).toContain('restore');
      expect(saved).toEqual([]);
    });

    it('版が違えば、割合の対象の違いより先にCONFLICTにする', async () => {
      const { service } = setup({ expense: correctedTimes(1) });

      const error = await failureOf(
        service.correct(correction(changedParticipants)),
      );

      expect(error.code).toBe('CONFLICT');
    });
  });

  describe('再送（RC-POST-2・3）', () => {
    it.each(both)(
      '%sの成功記録があれば、在籍を確認せず同じ支出IDを返す',
      async (_name, change) => {
        const { service, calls } = setup({ replays: [[replayed]] });

        await expect(change(service)).resolves.toEqual({ expenseId });

        expect(calls.slice(calls.indexOf('begin'))).toEqual([
          'begin',
          'replay',
          'rollback',
        ]);
      },
    );

    it.each(both)(
      '%sの操作IDを違う内容で使っていれば、在籍を確認せずOPERATION_MISMATCHにする',
      async (_name, change) => {
        const { service, calls } = setup({ replays: [[mismatch]] });

        expect((await failureOf(change(service))).code).toBe(
          'OPERATION_MISMATCH',
        );
        expect(calls).not.toContain('confirm');
      },
    );

    it.each<readonly [string, Scenario]>([
      ['在籍を確認できなくなった', { membership: notAvailable }],
      ['支出の版が進んだ', { expense: correctedTimes(1) }],
      ['支出が取り消された', { expense: cancelled() }],
      ['そのGroupに支出がない', { expense: null }],
      ['支出を復号できない', { restoreFails: true }],
    ])(
      'Lockを待つ間に同じ操作が確定し、%s場合も、確定した結果を返す',
      async (_name, scenario) => {
        for (const [, change] of both) {
          const same = setup({ ...scenario, replays: [[missing, replayed]] });
          const other = setup({ ...scenario, replays: [[missing, mismatch]] });

          await expect(change(same.service)).resolves.toEqual({ expenseId });
          expect((await failureOf(change(other.service))).code).toBe(
            'OPERATION_MISMATCH',
          );
          expect([...same.saved, ...other.saved]).toEqual([]);
        }
      },
    );

    it('訂正の照合へ、種別・支出・版・理由・全項目を渡し、意味のない違いだけをそろえる', async () => {
      const first = setup();
      const second = setup();

      await first.service.correct(
        correction({ description: undefined, reason: undefined }),
      );
      await second.service.correct(
        correction({
          description: null,
          reason: null,
          allocations: [...correction().allocations].reverse(),
        }),
      );

      expect(second.operations).toEqual(first.operations);
      expect(first.operations).toEqual([
        {
          groupId,
          actorSubject: registrant,
          operationId,
          expenseId,
          change: {
            kind: 'Correct',
            expectedVersion: 1,
            reason: null,
            content: {
              occurredOn: '2026-12-24',
              amount: 2001,
              description: null,
              payerParticipantId: 'participant-2',
              allocations: [
                { participantId: 'participant-1', percentage: 30 },
                { participantId: 'participant-2', percentage: 70 },
              ],
            },
          },
        },
      ]);
    });

    it('取消の照合へ、種別・支出・版と、入力のままの理由を渡す', async () => {
      const { service, operations } = setup();
      const decomposed = 'カ\u3099ソリンの重複';

      await service.cancel(cancellation({ reason: decomposed }));

      expect(operations).toEqual([
        {
          groupId,
          actorSubject: registrant,
          operationId,
          expenseId,
          change: { kind: 'Cancel', expectedVersion: 1, reason: decomposed },
        },
      ]);
    });
  });

  describe('同時実行（RC-INV-2）', () => {
    it.each(both)(
      '%sが一意制約で負けたら、新しいTransactionで再送だけを照合する',
      async (_name, change) => {
        const lose = (second: ExpenseRegistrationReplay) =>
          setup({
            commit: 'duplicate',
            replays: [[missing, missing], [second]],
          });
        const same = lose(replayed);
        const other = lose(mismatch);
        const lost = lose(missing);

        await expect(change(same.service)).resolves.toEqual({ expenseId });
        expect((await failureOf(change(other.service))).code).toBe(
          'OPERATION_MISMATCH',
        );
        expect((await failureOf(change(lost.service))).code).toBe(
          'UNAVAILABLE',
        );

        for (const { calls, operations } of [same, other]) {
          expect(calls.slice(calls.indexOf('save'))).toEqual([
            'save',
            'begin',
            'replay',
            'rollback',
          ]);
          expect(operations[1]).toEqual(operations[0]);
        }
        expect(lost.calls.filter((call) => call === 'save')).toHaveLength(1);
      },
    );
  });

  describe('障害（RC-FAIL-4）', () => {
    const secret = `internal ${registrant} ${groupId}`;
    const settledOnce = (): GroupExpense =>
      registered().correctAmount({
        expectedExpenseVersion: 1,
        expectedCaseVersion: 1,
        caseFact: {
          caseId: otherId,
          groupId,
          expenseId,
          version: 1,
          lifecycle: 'Rejected',
          allTargetsReleased: true,
        },
        actorSubject: registrant,
        currentOwnerSubject: owner,
        amount: 900,
        reason: '却下後の訂正',
        correctedAt: new Date(registeredAt),
      });

    it.each<[string, Scenario, number?]>([
      ['在籍確認の準備', { prepareFails: true }],
      ['最初の再送照合', { replays: [[new Error(secret)]] }],
      ['在籍確認', { membership: new Error(secret) }],
      ['行の固定', { lockFails: true }],
      ['再送の再照合', { replays: [[missing, new Error(secret)]] }],
      ['復号', { restoreFails: true }],
      ['保存または結果不明のcommit', { commit: new Error(secret) }],
      ['無効な時刻', { now: () => new Date(Number.NaN) }],
      ['別の支出の返却', { expense: registered({ id: otherId }) }],
      ['別のGroupの支出の返却', { expense: registered({ groupId: otherId }) }],
      ['精算の履歴がある支出の返却', { expense: settledOnce() }, 2],
      [
        '参加順の不正な在籍確認の結果',
        {
          membership: { ...member(), joinOrder: 0 } as ExpenseChangeMembership,
        },
      ],
    ])(
      '%sで失敗したら、再実行せず原因を含まないUNAVAILABLEにする',
      async (_name, scenario, expectedVersion = 1) => {
        for (const [, change] of both) {
          const { service, saved, calls } = setup(scenario);

          const error = await failureOf(change(service, { expectedVersion }));

          expect(error.code).toBe('UNAVAILABLE');
          expect(saved).toEqual([]);
          expect(
            calls.filter((call) => call === 'begin').length,
          ).toBeLessThanOrEqual(1);
          expect(error.cause).toBeUndefined();
          expect(error.message).not.toContain(registrant);
          expect(error.message).not.toContain(groupId);
        }
      },
    );

    it('入力の拒否も、入力値をmessageと原因に含めない', async () => {
      const { service } = setup();

      const error = await failureOf(
        service.cancel(cancellation({ reason: ' 秘密の理由 ' })),
      );

      expect(error.message).not.toContain('秘密の理由');
      expect(error.cause).toBeUndefined();
    });
  });
});
