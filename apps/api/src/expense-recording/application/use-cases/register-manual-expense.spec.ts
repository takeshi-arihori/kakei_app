import { describe, expect, it } from 'vitest';

import type {
  ExpenseRegistration,
  ExpenseRegistrationDecision,
  ExpenseRegistrationOperation,
  ExpenseRegistrationOutcome,
  ExpenseRegistrationReplay,
  ExpenseRegistrationScope,
  ExpenseRegistrationStore,
} from '../expense-registration-store.js';
import type {
  ExpenseRegistrationMembership,
  ExpenseRegistrationMembershipPort,
} from '../expense-registration-membership-port.js';
import {
  RegisterManualExpenseApplicationError,
  RegisterManualExpenseService,
  type RegisterManualExpenseCommand,
} from './register-manual-expense.js';

const groupId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';
const savedExpenseId = '33333333-3333-4333-8333-333333333333';
const newExpenseId = '44444444-4444-4444-8444-444444444444';
const actorSubject = 'actor-sample';

/** 貸し出すquery能力の代わり。Use Caseが中身に触れず同じ参照を渡すことを確かめる。 */
type FakeQuery = Readonly<{ transaction: number }>;

const missing: ExpenseRegistrationReplay = { kind: 'Missing' };
const replayed: ExpenseRegistrationReplay = {
  kind: 'Replayed',
  expenseId: savedExpenseId,
};
const mismatch: ExpenseRegistrationReplay = { kind: 'Mismatch' };
const confirmed = (
  ...participantIds: string[]
): ExpenseRegistrationMembership => ({
  kind: 'Confirmed',
  participants: participantIds.map((participantId, index) => ({
    participantId,
    joinOrder: index + 1,
  })),
});

type Scenario = {
  /** Transactionごとの再送照合の結果。Transactionの中で呼ばれた順に返す。 */
  replays?: readonly (readonly (ExpenseRegistrationReplay | Error)[])[];
  membership?: ExpenseRegistrationMembership | Error;
  prepareFails?: boolean;
  /** Transactionごとの保存の結果。 */
  commits?: readonly ('ok' | 'duplicate' | Error)[];
  now?: () => Date;
  nextExpenseId?: () => string;
};

const setup = (scenario: Scenario = {}) => {
  const calls: string[] = [];
  const operations: ExpenseRegistrationOperation[] = [];
  const saved: ExpenseRegistration[] = [];
  const prepared: unknown[] = [];
  const lent: FakeQuery[] = [];
  const opened: FakeQuery[] = [];

  const store: ExpenseRegistrationStore<FakeQuery> = {
    async transact<Result>(
      operation: ExpenseRegistrationOperation,
      decide: (
        scope: ExpenseRegistrationScope<FakeQuery>,
      ) => Promise<ExpenseRegistrationDecision<Result>>,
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
      });
      if (decision.kind === 'Rollback') {
        calls.push('rollback');
        return { kind: 'Completed', result: decision.result };
      }
      calls.push('save');
      const commit = scenario.commits?.[index] ?? 'ok';
      if (commit instanceof Error) throw commit;
      if (commit === 'duplicate') return { kind: 'DuplicateOperation' };
      saved.push(decision.registration);
      return { kind: 'Completed', result: decision.result };
    },
  };

  const membership: ExpenseRegistrationMembershipPort<FakeQuery> = {
    prepare(input) {
      calls.push('prepare');
      prepared.push(input);
      if (scenario.prepareFails) {
        return Promise.reject(new Error(`key failure ${actorSubject}`));
      }
      return Promise.resolve({
        confirm: (query) => {
          calls.push('confirm');
          lent.push(query);
          const result =
            scenario.membership ?? confirmed('participant-1', 'participant-2');
          return result instanceof Error
            ? Promise.reject(result)
            : Promise.resolve(result);
        },
      });
    },
  };

  const service = new RegisterManualExpenseService(store, membership, {
    now:
      scenario.now ??
      (() => {
        calls.push('clock');
        return new Date('2026-12-25T03:04:05.678Z');
      }),
    nextExpenseId:
      scenario.nextExpenseId ??
      (() => {
        calls.push('id');
        return newExpenseId;
      }),
  });
  return { service, calls, operations, saved, prepared, lent, opened };
};

const command = (
  overrides: Partial<RegisterManualExpenseCommand> = {},
): RegisterManualExpenseCommand => ({
  actorSubject,
  groupId,
  operationId,
  occurredOn: '2026-12-24',
  amount: 1001,
  description: '架空の食材',
  payerParticipantId: 'participant-2',
  allocations: [
    { participantId: 'participant-1', percentage: 50 },
    { participantId: 'participant-2', percentage: 50 },
  ],
  ...overrides,
});

const failureOf = async (
  promise: Promise<unknown>,
): Promise<RegisterManualExpenseApplicationError> => {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(RegisterManualExpenseApplicationError);
  return error as RegisterManualExpenseApplicationError;
};

describe('RegisterManualExpenseService', () => {
  describe('登録（RE-POST-1、RE-INV-1）', () => {
    it('確認した参加順で配賦した支出と登録時刻を保存し、支出IDを返す', async () => {
      const { service, saved } = setup();

      await expect(service.register(command())).resolves.toEqual({
        expenseId: newExpenseId,
      });

      expect(saved).toHaveLength(1);
      const [registration] = saved;
      expect(registration.registeredAt).toBe('2026-12-25T03:04:05.678Z');
      const expense = registration.expense.snapshot();
      expect(expense.id.value).toBe(newExpenseId);
      expect(expense.groupId).toBe(groupId);
      expect(expense.sourceOwnerSubject).toBe(actorSubject);
      expect(expense.occurredOn.value).toBe('2026-12-24');
      expect(expense.total.amount).toBe(1001);
      expect(expense.description?.value).toBe('架空の食材');
      expect(expense.payerParticipantId).toBe('participant-2');
      // 端数の1円は同率なら実支払者が負う。
      expect(
        expense.allocations.map((a) => [
          a.participantId,
          a.joinOrder,
          a.percentage,
          a.burden.amount,
        ]),
      ).toEqual([
        ['participant-1', 1, 50, 500],
        ['participant-2', 2, 50, 501],
      ]);
    });

    it('参加順は入力の並びではなく、在籍確認の結果から決める', async () => {
      const { service, saved } = setup({
        membership: {
          kind: 'Confirmed',
          participants: [
            { participantId: 'participant-1', joinOrder: 5 },
            { participantId: 'participant-2', joinOrder: 2 },
          ],
        },
      });

      await service.register(command());

      expect(
        saved[0].expense
          .snapshot()
          .allocations.map((a) => [a.participantId, a.joinOrder]),
      ).toEqual([
        ['participant-2', 2],
        ['participant-1', 5],
      ]);
    });

    it('0%の参加者も登録事実に残す', async () => {
      const { service, saved } = setup();

      await service.register(
        command({
          allocations: [
            { participantId: 'participant-1', percentage: 0 },
            { participantId: 'participant-2', percentage: 100 },
          ],
        }),
      );

      expect(
        saved[0].expense.snapshot().allocations.map((a) => a.burden.amount),
      ).toEqual([0, 1001]);
    });

    it.each([
      ['1人', [100]],
      ['4人', [40, 30, 20, 10]],
    ])('参加者が%sのGroupでも登録できる', async (_name, percentages) => {
      const ids = percentages.map((_, index) => `participant-${index + 1}`);
      const { service, saved } = setup({ membership: confirmed(...ids) });

      await service.register(
        command({
          amount: 1000,
          payerParticipantId: 'participant-1',
          allocations: percentages.map((percentage, index) => ({
            participantId: ids[index],
            percentage,
          })),
        }),
      );

      expect(
        saved[0].expense
          .snapshot()
          .allocations.map((a) => [
            a.participantId,
            a.joinOrder,
            a.burden.amount,
          ]),
      ).toEqual(
        percentages.map((percentage, index) => [
          ids[index],
          index + 1,
          percentage * 10,
        ]),
      );
    });

    it('入力検査の後、再送・在籍・再送の順に確かめてから時刻とIDを決めて保存する', async () => {
      const { service, calls } = setup();

      await service.register(command());

      expect(calls).toEqual([
        'clock', // 発生日の上限を調べる入力検査
        'prepare',
        'begin',
        'replay',
        'confirm',
        'replay',
        'clock', // 登録時刻
        'id',
        'save',
      ]);
    });

    it('在籍確認へ操作者とGroupを渡し、開いたTransactionの能力をそのまま貸す', async () => {
      const { service, prepared, lent, opened } = setup();

      await service.register(command());

      expect(prepared).toEqual([{ groupId, actorSubject }]);
      expect(lent).toHaveLength(1);
      expect(lent[0]).toBe(opened[0]);
    });

    it('待機中に呼出し側が入力を書き換えても、検査した内容で保存する', async () => {
      const { service, saved } = setup();
      const input = command();
      const allocations = input.allocations as {
        participantId: string;
        percentage: number;
      }[];

      const registering = service.register(input);
      Object.assign(input, { amount: 9, description: '別の内容' });
      allocations[0].percentage = 100;
      allocations.pop();
      await registering;

      const expense = saved[0].expense.snapshot();
      expect(expense.total.amount).toBe(1001);
      expect(expense.description?.value).toBe('架空の食材');
      expect(expense.allocations.map((a) => a.percentage)).toEqual([50, 50]);
    });
  });

  describe('入力検査（RE-PRE-1〜4）', () => {
    const invalid: readonly (readonly [
      string,
      Partial<RegisterManualExpenseCommand>,
    ])[] = [
      ['groupIdがUUIDでない', { groupId: 'group-1' }],
      [
        'groupIdがUUIDv4でない',
        { groupId: '11111111-1111-1111-8111-111111111111' },
      ],
      ['groupIdが大文字', { groupId: 'AAAAAAAA-1111-4111-8111-111111111111' }],
      ['operationIdが空', { operationId: '' }],
      [
        'operationIdがUUIDv4でない',
        { operationId: '22222222-2222-7222-8222-222222222222' },
      ],
      [
        'operationIdの前後に余分な文字がある',
        { operationId: `${operationId}\n` },
      ],
      ['金額が0', { amount: 0 }],
      ['金額が負', { amount: -1 }],
      ['金額が小数', { amount: 1.5 }],
      ['金額がNaN', { amount: Number.NaN }],
      ['金額が上限を超える', { amount: 2_147_483_648 }],
      ['発生日の形式が違う', { occurredOn: '2026/12/24' }],
      ['発生日が実在しない', { occurredOn: '2026-02-29' }],
      ['発生日が翌日', { occurredOn: '2026-12-26' }],
      ['内容が空文字', { description: '' }],
      ['内容の前後に空白がある', { description: ' 食材' }],
      ['内容が51文字', { description: 'あ'.repeat(51) }],
      ['割合の対象がいない', { allocations: [] }],
      [
        '割合の対象が5人',
        {
          payerParticipantId: 'p1',
          allocations: ['p1', 'p2', 'p3', 'p4', 'p5'].map((participantId) => ({
            participantId,
            percentage: 20,
          })),
        },
      ],
      [
        '割合の対象が重複する',
        {
          allocations: [
            { participantId: 'participant-2', percentage: 50 },
            { participantId: 'participant-2', percentage: 50 },
          ],
        },
      ],
      [
        '割合の対象の識別子が空',
        {
          allocations: [
            { participantId: '', percentage: 50 },
            { participantId: 'participant-2', percentage: 50 },
          ],
        },
      ],
      [
        '割合が10%刻みでない',
        {
          allocations: [
            { participantId: 'participant-1', percentage: 45 },
            { participantId: 'participant-2', percentage: 55 },
          ],
        },
      ],
      [
        '割合の合計が100%でない',
        {
          allocations: [
            { participantId: 'participant-1', percentage: 50 },
            { participantId: 'participant-2', percentage: 40 },
          ],
        },
      ],
      ['実支払者が割合の対象にいない', { payerParticipantId: 'participant-3' }],
    ];

    it.each(invalid)(
      '%sなら、保存にも在籍確認にも進まず拒否する',
      async (_name, overrides) => {
        const { service, calls } = setup();

        const error = await failureOf(service.register(command(overrides)));

        expect(error.code).toBe('INVALID_INPUT');
        expect(calls.filter((call) => call !== 'clock')).toEqual([]);
      },
    );

    it.each([
      ['金額の下限', { amount: 1 }],
      ['金額の上限', { amount: 2_147_483_647 }],
      ['今日の発生日', { occurredOn: '2026-12-25' }],
      ['50文字の内容', { description: 'あ'.repeat(50) }],
      ['内容なし（null）', { description: null }],
      ['内容なし（省略）', { description: undefined }],
    ])('%sを受け付ける', async (_name, overrides) => {
      const { service } = setup();

      await expect(service.register(command(overrides))).resolves.toEqual({
        expenseId: newExpenseId,
      });
    });

    it.each([
      ['2026-12-24T14:59:59.999Z', '2026-12-25', 'INVALID_INPUT'],
      ['2026-12-24T15:00:00.000Z', '2026-12-25', 'accepted'],
      ['2026-12-31T15:00:00.000Z', '2027-01-01', 'accepted'],
      ['2026-12-31T15:00:00.000Z', '2027-01-02', 'INVALID_INPUT'],
    ])(
      '現在時刻%sに、発生日%sはAsia/Tokyoの暦日で%sになる',
      async (now, occurredOn, expected) => {
        const { service } = setup({ now: () => new Date(now) });

        const result = await service.register(command({ occurredOn })).then(
          () => 'accepted',
          (error: RegisterManualExpenseApplicationError) => error.code,
        );

        expect(result).toBe(expected);
      },
    );
  });

  describe('再送（RE-POST-2・3）', () => {
    it('成功記録があれば、在籍を確認せず保存済みの支出IDを返す', async () => {
      const { service, calls, saved } = setup({ replays: [[replayed]] });

      await expect(service.register(command())).resolves.toEqual({
        expenseId: savedExpenseId,
      });

      expect(calls).toEqual([
        'clock',
        'prepare',
        'begin',
        'replay',
        'rollback',
      ]);
      expect(saved).toEqual([]);
    });

    it('同じ操作IDで内容が違えば、在籍を確認せずOPERATION_MISMATCHにする', async () => {
      const { service, calls } = setup({ replays: [[mismatch]] });

      const error = await failureOf(service.register(command()));

      expect(error.code).toBe('OPERATION_MISMATCH');
      expect(calls).not.toContain('confirm');
    });

    it.each([
      ['Confirmed', confirmed('participant-1', 'participant-2')],
      ['参加者が違うConfirmed', confirmed('participant-1')],
      ['NotAvailable', { kind: 'NotAvailable' } as const],
    ])(
      '在籍確認が%sでも、待つ間に確定した同じ操作の結果を返す',
      async (_name, membership) => {
        const { service, saved } = setup({
          replays: [[missing, replayed]],
          membership,
        });

        await expect(service.register(command())).resolves.toEqual({
          expenseId: savedExpenseId,
        });
        expect(saved).toEqual([]);
      },
    );

    it('在籍確認を待つ間に別の内容で確定していれば、NotAvailableでもOPERATION_MISMATCHにする', async () => {
      const { service } = setup({
        replays: [[missing, mismatch]],
        membership: { kind: 'NotAvailable' },
      });

      expect((await failureOf(service.register(command()))).code).toBe(
        'OPERATION_MISMATCH',
      );
    });

    it('割合の並び順と、内容の省略・nullの違いは、同じ内容として照合する', async () => {
      const first = setup();
      const second = setup();

      await first.service.register(command({ description: undefined }));
      await second.service.register(
        command({
          description: null,
          allocations: [...command().allocations].reverse(),
        }),
      );

      expect(second.operations).toEqual(first.operations);
      expect(first.operations).toEqual([
        {
          groupId,
          actorSubject,
          operationId,
          content: {
            occurredOn: '2026-12-24',
            amount: 1001,
            description: null,
            payerParticipantId: 'participant-2',
            allocations: [
              { participantId: 'participant-1', percentage: 50 },
              { participantId: 'participant-2', percentage: 50 },
            ],
          },
        },
      ]);
    });

    it('内容は入力のまま照合へ渡し、正規化しない', async () => {
      const { service, operations } = setup();
      const decomposed = 'カ\u3099ソリン';

      await service.register(command({ description: decomposed }));

      expect(operations[0].content.description).toBe(decomposed);
    });
  });

  describe('拒否（RE-FAIL-1・2）', () => {
    it('在籍を確認できなければ、理由を区別せずNOT_FOUNDにして保存しない', async () => {
      const { service, calls, saved } = setup({
        membership: { kind: 'NotAvailable' },
      });

      const error = await failureOf(service.register(command()));

      expect(error.code).toBe('NOT_FOUND');
      expect(calls.slice(-3)).toEqual(['confirm', 'replay', 'rollback']);
      expect(saved).toEqual([]);
    });

    it.each([
      ['参加者が増えた', confirmed('participant-1', 'participant-2', 'p3')],
      ['参加者が減った', confirmed('participant-2')],
      ['同じ人数で入れ替わった', confirmed('participant-2', 'p3')],
    ])('%sら、CONFLICTにして保存しない', async (_name, membership) => {
      const { service, calls, saved } = setup({ membership });

      const error = await failureOf(service.register(command()));

      expect(error.code).toBe('CONFLICT');
      expect(calls.at(-1)).toBe('rollback');
      expect(calls).not.toContain('id');
      expect(saved).toEqual([]);
    });
  });

  describe('同時実行（RE-INV-2）', () => {
    it('一意制約で負けたら、新しいTransactionで再送だけを照合して先行した結果を返す', async () => {
      const { service, calls, operations, saved } = setup({
        commits: ['duplicate'],
        replays: [[missing, missing], [replayed]],
      });

      await expect(service.register(command())).resolves.toEqual({
        expenseId: savedExpenseId,
      });

      expect(calls.slice(calls.indexOf('save'))).toEqual([
        'save',
        'begin',
        'replay',
        'rollback',
      ]);
      expect(operations[1]).toEqual(operations[0]);
      expect(saved).toEqual([]);
    });

    it('先行した操作の内容が違えばOPERATION_MISMATCHにする', async () => {
      const { service } = setup({
        commits: ['duplicate'],
        replays: [[missing, missing], [mismatch]],
      });

      expect((await failureOf(service.register(command()))).code).toBe(
        'OPERATION_MISMATCH',
      );
    });

    it('負けた後に成功記録が見つからなければ、保存をやり直さずUNAVAILABLEにする', async () => {
      const { service, calls } = setup({
        commits: ['duplicate'],
        replays: [[missing, missing], [missing]],
      });

      expect((await failureOf(service.register(command()))).code).toBe(
        'UNAVAILABLE',
      );
      expect(calls.filter((call) => call === 'save')).toHaveLength(1);
      expect(calls.filter((call) => call === 'begin')).toHaveLength(2);
    });
  });

  describe('障害（RE-FAIL-3）', () => {
    const secret = `internal ${actorSubject} ${groupId}`;

    it.each<readonly [string, Scenario]>([
      ['在籍確認の準備', { prepareFails: true }],
      ['最初の再送照合', { replays: [[new Error(secret)]] }],
      ['在籍確認', { membership: new Error(secret) }],
      ['再送の再照合', { replays: [[missing, new Error(secret)]] }],
      ['保存または結果不明のcommit', { commits: [new Error(secret)] }],
      [
        '負けた後の再送照合',
        {
          commits: ['duplicate'],
          replays: [[missing, missing], [new Error(secret)]],
        },
      ],
      ['無効な時刻', { now: () => new Date(Number.NaN) }],
      [
        '時刻の取得',
        {
          now: () => {
            throw new Error(secret);
          },
        },
      ],
      [
        '支出IDの生成',
        {
          nextExpenseId: () => {
            throw new Error(secret);
          },
        },
      ],
      ['空の支出ID', { nextExpenseId: () => '' }],
      [
        '参加順が重複した在籍確認の結果',
        {
          membership: {
            kind: 'Confirmed',
            participants: [
              { participantId: 'participant-1', joinOrder: 1 },
              { participantId: 'participant-2', joinOrder: 1 },
            ],
          },
        },
      ],
      [
        '参加者が重複した在籍確認の結果',
        { membership: confirmed('participant-1', 'participant-1') },
      ],
      ['参加者がいない在籍確認の結果', { membership: confirmed() }],
      [
        '参加者が5人の在籍確認の結果',
        { membership: confirmed('p1', 'p2', 'p3', 'p4', 'p5') },
      ],
    ])(
      '%sで失敗したら、再実行せず原因を含まないUNAVAILABLEにする',
      async (_name, scenario) => {
        const { service, saved, calls } = setup(scenario);

        const error = await failureOf(service.register(command()));

        expect(error.code).toBe('UNAVAILABLE');
        expect(saved).toEqual([]);
        expect(
          calls.filter((call) => call === 'save').length,
        ).toBeLessThanOrEqual(1);
        expect(error.cause).toBeUndefined();
        expect(error.message).not.toContain(actorSubject);
        expect(error.message).not.toContain(groupId);
      },
    );

    it('入力の拒否も、入力値をmessageと原因に含めない', async () => {
      const { service } = setup();

      const error = await failureOf(
        service.register(command({ description: ' 秘密の買い物 ' })),
      );

      expect(error.message).not.toContain('秘密の買い物');
      expect(error.cause).toBeUndefined();
    });
  });
});
