import { describe, expect, it } from 'vitest';

import type { SettlementCase } from '../../domain/settlement-case.js';
import { SettlementOperationError } from '../settlement-operation-error.js';
import type { SettlementOperationMembership } from '../settlement-operation-membership-port.js';
import type {
  SettlementOperation,
  SettlementOperationDecision,
  SettlementOperationOutcome,
  SettlementOperationReplay,
  SettlementOperationScope,
  SettlementOperationStore,
} from '../settlement-operation-store.js';
import type {
  SettlementRequestExpense,
  SettlementStartFact,
} from '../settlement-request-expense-port.js';
import {
  RequestSettlementService,
  type RequestSettlementCommand,
} from './request-settlement.js';

const groupId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';
const expenseA = 'aaaaaaaa-3333-4333-8333-333333333333';
const expenseB = 'bbbbbbbb-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const earlierId = '55555555-5555-4555-8555-555555555555';
const actorSubject = 'actor-sample';
const requestedAt = '2027-01-02T03:04:05.678Z';
/** 生成する順のID。最初が精算、次がRevision、残りが送金の指示になる。 */
const generatedId = (index: number): string =>
  `99999999-9999-4999-8999-${String(index).padStart(12, '0')}`;
const settlementId = generatedId(1);

type FakeQuery = Readonly<{ transaction: number }>;

const missing: SettlementOperationReplay = { kind: 'Missing' };
const replayed: SettlementOperationReplay = {
  kind: 'Replayed',
  settlementId: earlierId,
};
const mismatch: SettlementOperationReplay = { kind: 'Mismatch' };
const notAvailable: SettlementOperationMembership = { kind: 'NotAvailable' };
const member = (
  participantId = 'participant-1',
  joinOrder = 1,
): SettlementOperationMembership => ({
  kind: 'Confirmed',
  participantId,
  joinOrder,
  isCurrentOwner: false,
});

/** participant-1が払い、`shares`の割合で2人が負担する支出。 */
const expenseOf = (
  overrides: Partial<SettlementRequestExpense> = {},
  shares: readonly [number, number] = [50, 50],
): SettlementRequestExpense => {
  const amount = overrides.amount ?? 1000n;
  const first = (amount * BigInt(shares[0])) / 100n;
  return {
    expenseId: expenseA,
    groupId,
    occurredOn: '2026-12-24',
    description: '架空の食材',
    version: 3,
    amount,
    payerParticipantId: 'participant-1',
    allocations: [
      {
        participantId: 'participant-1',
        joinOrder: 1,
        percentage: shares[0],
        burden: first,
      },
      {
        participantId: 'participant-2',
        joinOrder: 2,
        percentage: shares[1],
        burden: amount - first,
      },
    ],
    canBeSettled: true,
    ...overrides,
  };
};
const secondExpense = (
  overrides: Partial<SettlementRequestExpense> = {},
  shares?: readonly [number, number],
): SettlementRequestExpense =>
  expenseOf({ expenseId: expenseB, version: 1, ...overrides }, shares);

type Scenario = {
  /** Transactionごとの再送照合の結果。Transactionの中で呼ばれた順に返す。 */
  replays?: readonly (readonly (SettlementOperationReplay | Error)[])[];
  membership?: SettlementOperationMembership | Error;
  prepareFails?: boolean;
  /** 固定した支出。`null`は、1件でもそのGroupにないこと。 */
  expenses?: readonly SettlementRequestExpense[] | null | Error;
  writeFails?: boolean;
  /** 最初のTransactionの保存の結果。 */
  commit?: 'ok' | 'duplicate' | Error;
  now?: () => Date;
  nextId?: () => string;
};

const setup = (scenario: Scenario = {}) => {
  const calls: string[] = [];
  const operations: SettlementOperation[] = [];
  const saved: SettlementCase[] = [];
  const prepared: unknown[] = [];
  const lent: FakeQuery[] = [];
  const opened: FakeQuery[] = [];
  const selections: unknown[] = [];
  const written: (SettlementStartFact & { kind: string })[] = [];
  const { expenses = [expenseOf(), secondExpense()] } = scenario;

  const store: SettlementOperationStore<FakeQuery> = {
    async transact<Result>(
      operation: SettlementOperation,
      decide: (
        scope: SettlementOperationScope<FakeQuery>,
      ) => Promise<SettlementOperationDecision<Result>>,
    ): Promise<SettlementOperationOutcome<Result>> {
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
      if (scenario.commit instanceof Error) throw scenario.commit;
      if (scenario.commit === 'duplicate')
        return { kind: 'DuplicateOperation' };
      saved.push(decision.settlement);
      return { kind: 'Completed', result: decision.result };
    },
  };

  const write = (kind: string) => (fact: SettlementStartFact) => {
    calls.push(kind);
    if (scenario.writeFails) return Promise.reject(new Error(actorSubject));
    written.push({ kind, ...fact });
    return Promise.resolve();
  };
  let generated = 0;
  const service = new RequestSettlementService<FakeQuery>(
    store,
    {
      prepare(input) {
        calls.push('prepare');
        prepared.push(input);
        if (scenario.prepareFails)
          return Promise.reject(new Error(actorSubject));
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
      lock(query, selection) {
        calls.push('lock');
        lent.push(query);
        selections.push(selection);
        if (expenses instanceof Error) return Promise.reject(expenses);
        return Promise.resolve(
          expenses && {
            expenses,
            startSettlement: write('start'),
            settleAtOnce: write('settle'),
          },
        );
      },
    },
    {
      now:
        scenario.now ??
        (() => {
          calls.push('clock');
          return new Date(requestedAt);
        }),
      nextId: scenario.nextId ?? (() => generatedId((generated += 1))),
    },
  );
  return {
    service,
    calls,
    operations,
    saved,
    prepared,
    lent,
    opened,
    selections,
    written,
  };
};

const command = (
  overrides: Partial<RequestSettlementCommand> = {},
): RequestSettlementCommand => ({
  actorSubject,
  groupId,
  operationId,
  expenses: [
    { expenseId: expenseA, expectedVersion: 3 },
    { expenseId: expenseB, expectedVersion: 1 },
  ],
  ...overrides,
});

const failureOf = async (
  promise: Promise<unknown>,
): Promise<SettlementOperationError> => {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SettlementOperationError);
  return error as SettlementOperationError;
};

const uuidOf = (index: number): string =>
  `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, '0')}`;
const manyExpenses = (count: number): SettlementRequestExpense[] =>
  Array.from({ length: count }, (_, index) =>
    expenseOf({ expenseId: uuidOf(index), version: 1 }),
  );
const selectionOf = (expenses: readonly SettlementRequestExpense[]) =>
  expenses.map(({ expenseId, version }) => ({
    expenseId,
    expectedVersion: version,
  }));

describe('RequestSettlementService', () => {
  describe('成立（AC-1）', () => {
    it('残高・送金案・必要承認者を固定した精算を保存し、支出を精算中にする', async () => {
      const { service, saved, written } = setup();

      await expect(service.request(command())).resolves.toEqual({
        settlementId,
      });

      expect(saved).toHaveLength(1);
      const [settlement] = saved;
      expect([
        settlement.caseId,
        settlement.version,
        settlement.status,
      ]).toEqual([settlementId, 1, 'AwaitingApproval']);
      const { snapshot } = settlement;
      expect([snapshot.snapshotId, snapshot.submittedAt]).toEqual([
        generatedId(2),
        requestedAt,
      ]);
      expect(snapshot.applicant).toEqual({
        actorSubject,
        participantId: 'participant-1',
        joinOrder: 1,
      });
      expect(
        snapshot.content.expenses.map((fact) => ({
          ...fact,
          canBeSettled: true,
        })),
      ).toEqual([expenseOf(), secondExpense()]);
      expect(
        snapshot.content.balances.map((b) => [b.participantId, b.amount]),
      ).toEqual([
        ['participant-1', 1000n],
        ['participant-2', -1000n],
      ]);
      expect(snapshot.content.requiredApproverIds).toEqual([
        'participant-1',
        'participant-2',
      ]);
      expect(snapshot.paymentInstructionCandidates).toEqual([
        {
          instructionId: generatedId(3),
          payerParticipantId: 'participant-2',
          payeeParticipantId: 'participant-1',
          amount: 1000n,
          currency: 'JPY',
        },
      ]);
      expect(settlement.approvals).toEqual([
        {
          snapshotId: generatedId(2),
          participantId: 'participant-1',
          decision: 'Approved',
          decidedAt: requestedAt,
          reason: null,
        },
      ]);
      expect(written).toEqual([
        { kind: 'start', settlementId, at: new Date(requestedAt) },
      ]);
    });

    it('選んだ支出に関わらない参加者も申請でき、本人の承認は記録しない', async () => {
      const { service, saved } = setup({
        membership: member('participant-9', 9),
      });

      await service.request(command());

      expect(saved[0].snapshot.applicant).toEqual({
        actorSubject,
        participantId: 'participant-9',
        joinOrder: 9,
      });
      expect(saved[0].status).toBe('AwaitingApproval');
      expect(saved[0].approvals).toEqual([]);
    });

    it('待機中に呼出し側が入力を書き換えても、検査した内容で申請する', async () => {
      const { service, saved, operations } = setup();
      const input = command();
      const selected = input.expenses as {
        expenseId: string;
        expectedVersion: number;
      }[];

      const requesting = service.request(input);
      Object.assign(input, { groupId: otherId, actorSubject: 'someone-else' });
      selected[0].expectedVersion = 9;
      selected.pop();
      await requesting;

      expect(operations[0].groupId).toBe(groupId);
      expect(saved[0].snapshot.applicant.actorSubject).toBe(actorSubject);
      expect(saved[0].targetExpenseIds).toEqual([expenseA, expenseB]);
    });
  });

  describe('全員0円（AC-2）', () => {
    it('申請者の承認だけで足りれば、その場で完了し、支出を精算済みにする', async () => {
      const { service, saved, written } = setup({
        expenses: [expenseOf({}, [100, 0]), secondExpense({}, [100, 0])],
      });

      await service.request(command());

      expect([saved[0].status, saved[0].archivedAt]).toEqual([
        'Archived',
        requestedAt,
      ]);
      expect(saved[0].snapshot.paymentInstructionCandidates).toEqual([]);
      expect(written).toEqual([
        { kind: 'settle', settlementId, at: new Date(requestedAt) },
      ]);
    });

    it('ほかの人の承認が要れば、全員0円でも支出を精算中にして承認を待つ', async () => {
      const { service, saved, written } = setup({
        expenses: [
          expenseOf(),
          secondExpense({ payerParticipantId: 'participant-2' }),
        ],
      });

      await service.request(command());

      expect(saved[0].snapshot.paymentInstructionCandidates).toEqual([]);
      expect(saved[0].status).toBe('AwaitingApproval');
      expect(written.map(({ kind }) => kind)).toEqual(['start']);
    });

    it('必要承認者でない人の申請は、全員0円でも完了しない', async () => {
      const { service, saved, written } = setup({
        membership: member('participant-2', 2),
        expenses: [expenseOf({}, [100, 0]), secondExpense({}, [100, 0])],
      });

      await service.request(command());

      expect(saved[0].status).toBe('AwaitingApproval');
      expect(written.map(({ kind }) => kind)).toEqual(['start']);
    });
  });

  describe('判定順と能力の貸出し（AC-3）', () => {
    it('再送・在籍・支出の固定・再送の順に確かめ、時刻を決めて、支出を変えてから保存する', async () => {
      const { service, calls } = setup();

      await service.request(command());

      expect(calls).toEqual([
        'prepare',
        'begin',
        'replay',
        'confirm',
        'lock',
        'replay',
        'clock',
        'start',
        'save',
      ]);
    });

    it('開いたTransactionの能力をそのまま貸し、各Portへ必要な値だけを渡す', async () => {
      const { service, prepared, lent, opened, selections } = setup();

      await service.request(
        command({ expenses: [...command().expenses].reverse() }),
      );

      expect(prepared).toEqual([{ groupId, actorSubject }]);
      expect(lent).toHaveLength(2);
      for (const query of lent) expect(query).toBe(opened[0]);
      expect(selections).toEqual([
        { groupId, expenseIds: [expenseA, expenseB] },
      ]);
    });
  });

  describe('入力検査（AC-4）', () => {
    const one = { expenseId: expenseA, expectedVersion: 3 };
    it.each<readonly [string, Partial<RequestSettlementCommand>]>([
      ['groupIdがUUIDv4でない', { groupId: 'group-1' }],
      ['operationIdの後に改行がある', { operationId: `${operationId}\n` }],
      ['支出を選んでいない', { expenses: [] }],
      ['101件を選んだ', { expenses: selectionOf(manyExpenses(101)) }],
      ['同じ支出を2回選んだ', { expenses: [one, one] }],
      [
        '同じ支出を違う版で選んだ',
        { expenses: [one, { ...one, expectedVersion: 4 }] },
      ],
      [
        '支出のIDがUUIDv4でない',
        { expenses: [one, { ...one, expenseId: 'expense-1' }] },
      ],
      [
        '支出のIDが大文字',
        { expenses: [{ ...one, expenseId: expenseA.toUpperCase() }] },
      ],
      ['版が0', { expenses: [{ ...one, expectedVersion: 0 }] }],
      ['版が小数', { expenses: [{ ...one, expectedVersion: 1.5 }] }],
      [
        '版が上限を超える',
        { expenses: [{ ...one, expectedVersion: 2_147_483_648 }] },
      ],
    ])('%sなら、I/Oの前にINVALID_INPUTにする', async (_name, overrides) => {
      const { service, calls } = setup();

      const error = await failureOf(service.request(command(overrides)));

      expect(error.code).toBe('INVALID_INPUT');
      expect(calls).toEqual([]);
    });

    it('100件と、版の上限を受け付ける', async () => {
      const expenses = manyExpenses(99);
      expenses.push(
        expenseOf({ expenseId: uuidOf(99), version: 2_147_483_647 }),
      );
      const { service, saved } = setup({ expenses });

      await service.request(command({ expenses: selectionOf(expenses) }));

      expect(saved[0].targetExpenseIds).toHaveLength(100);
    });
  });

  describe('見つからない（AC-5）', () => {
    it('在籍しない人と、そのGroupにない支出を、区別しないNOT_FOUNDにする', async () => {
      const outsider = setup({ membership: notAvailable });
      const absent = setup({ expenses: null });

      const errors = [
        await failureOf(outsider.service.request(command())),
        await failureOf(absent.service.request(command())),
      ];

      expect(errors.map(({ code }) => code)).toEqual([
        'NOT_FOUND',
        'NOT_FOUND',
      ]);
      expect(errors[1].message).toBe(errors[0].message);
      for (const { saved, written, calls } of [outsider, absent]) {
        expect([saved, written]).toEqual([[], []]);
        expect(calls.at(-1)).toBe('rollback');
      }
      // 在籍を確認できなければ、支出の行に触れない。
      expect(outsider.calls).not.toContain('lock');
    });
  });

  describe('競合と合計の上限（AC-6）', () => {
    it.each<readonly [string, readonly SettlementRequestExpense[]]>([
      ['版が進んだ', [expenseOf(), secondExpense({ version: 2 })]],
      ['版が古い', [expenseOf({ version: 2 }), secondExpense()]],
      ['精算に選べない', [expenseOf(), secondExpense({ canBeSettled: false })]],
    ])(
      '1件でも%s支出があれば、全体をCONFLICTにして何も変えない',
      async (_name, expenses) => {
        const { service, saved, written, calls } = setup({ expenses });

        const error = await failureOf(service.request(command()));

        expect(error.code).toBe('CONFLICT');
        expect([saved, written]).toEqual([[], []]);
        expect(calls.at(-1)).toBe('rollback');
      },
    );

    it('合計が上限ちょうどなら申請でき、1円でも超えればINVALID_INPUTにして何も変えない', async () => {
      const first = expenseOf({ amount: 2_147_483_646n });
      const within = setup({
        expenses: [first, secondExpense({ amount: 1n })],
      });
      const beyond = setup({
        expenses: [first, secondExpense({ amount: 2n })],
      });

      await within.service.request(command());
      const error = await failureOf(beyond.service.request(command()));

      expect(within.saved).toHaveLength(1);
      expect(error.code).toBe('INVALID_INPUT');
      expect([beyond.saved, beyond.written]).toEqual([[], []]);
      expect(beyond.calls.at(-1)).toBe('rollback');
    });

    it('合計の上限を超えていても、競合を先に知らせる', async () => {
      const { service } = setup({
        expenses: [
          expenseOf({ amount: 2_147_483_647n }),
          secondExpense({ canBeSettled: false }),
        ],
      });

      const error = await failureOf(service.request(command()));

      expect(error.code).toBe('CONFLICT');
    });
  });

  describe('再送（AC-7）', () => {
    it('成功記録があれば、在籍を確認せず最初の精算のIDを返す', async () => {
      const { service, calls } = setup({ replays: [[replayed]] });

      await expect(service.request(command())).resolves.toEqual({
        settlementId: earlierId,
      });

      expect(calls.slice(calls.indexOf('begin'))).toEqual([
        'begin',
        'replay',
        'rollback',
      ]);
    });

    it('操作IDを違う内容で使っていれば、在籍を確認せずOPERATION_MISMATCHにする', async () => {
      const { service, calls } = setup({ replays: [[mismatch]] });

      const error = await failureOf(service.request(command()));

      expect(error.code).toBe('OPERATION_MISMATCH');
      expect(calls).not.toContain('confirm');
    });

    it.each<readonly [string, Scenario]>([
      ['在籍を確認できなくなった', { membership: notAvailable }],
      ['支出がそのGroupに見つからない', { expenses: null }],
      [
        '支出が精算中になった',
        {
          expenses: [
            expenseOf({ version: 4, canBeSettled: false }),
            secondExpense({ version: 2, canBeSettled: false }),
          ],
        },
      ],
    ])(
      'Lockを待つ間に同じ操作が確定し、%s場合も、確定した結果を返す',
      async (_name, scenario) => {
        const same = setup({ ...scenario, replays: [[missing, replayed]] });
        const other = setup({ ...scenario, replays: [[missing, mismatch]] });

        await expect(same.service.request(command())).resolves.toEqual({
          settlementId: earlierId,
        });
        const error = await failureOf(other.service.request(command()));

        expect(error.code).toBe('OPERATION_MISMATCH');
        expect([...same.saved, ...other.saved]).toEqual([]);
        expect([...same.written, ...other.written]).toEqual([]);
      },
    );

    it('照合へ、種別と支出と版を渡し、選んだ順の違いだけをそろえる', async () => {
      const first = setup();
      const second = setup();

      await first.service.request(command());
      await second.service.request(
        command({ expenses: [...command().expenses].reverse() }),
      );

      expect(first.operations).toEqual([
        {
          groupId,
          actorSubject,
          operationId,
          action: {
            kind: 'Request',
            expenses: [
              { expenseId: expenseA, expectedVersion: 3 },
              { expenseId: expenseB, expectedVersion: 1 },
            ],
          },
        },
      ]);
      expect(second.operations).toEqual(first.operations);
    });
  });

  describe('同時実行（AC-7）', () => {
    it('一意制約で負けたら、新しいTransactionで再送だけを照合する', async () => {
      const lose = (second: SettlementOperationReplay) =>
        setup({ commit: 'duplicate', replays: [[missing, missing], [second]] });
      const same = lose(replayed);
      const other = lose(mismatch);
      const lost = lose(missing);

      await expect(same.service.request(command())).resolves.toEqual({
        settlementId: earlierId,
      });
      expect((await failureOf(other.service.request(command()))).code).toBe(
        'OPERATION_MISMATCH',
      );
      expect((await failureOf(lost.service.request(command()))).code).toBe(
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
    });
  });

  describe('障害（AC-8）', () => {
    const secret = `internal ${actorSubject} ${groupId}`;

    it.each<readonly [string, Scenario]>([
      ['在籍確認の準備', { prepareFails: true }],
      ['最初の再送照合', { replays: [[new Error(secret)]] }],
      ['在籍確認', { membership: new Error(secret) }],
      ['支出の固定', { expenses: new Error(secret) }],
      ['再送の再照合', { replays: [[missing, new Error(secret)]] }],
      ['支出の変更', { writeFails: true }],
      ['保存または結果不明のcommit', { commit: new Error(secret) }],
      ['無効な時刻', { now: () => new Date(Number.NaN) }],
      ['形式の違うIDの生成', { nextId: () => 'not-a-uuid' }],
      ['選んだ支出の不足', { expenses: [expenseOf()] }],
      [
        '選んでいない支出の返却',
        { expenses: [expenseOf(), secondExpense({ expenseId: otherId })] },
      ],
      [
        '余分な支出の返却',
        {
          expenses: [
            expenseOf(),
            secondExpense(),
            secondExpense({ expenseId: otherId }),
          ],
        },
      ],
      ['同じ支出の二重の返却', { expenses: [expenseOf(), expenseOf()] }],
      [
        '別のGroupの支出の返却',
        { expenses: [expenseOf(), secondExpense({ groupId: otherId })] },
      ],
      [
        '負担の合わない支出の返却',
        { expenses: [expenseOf(), secondExpense({ allocations: [] })] },
      ],
    ])(
      '%sで失敗したら、再実行せず原因を含まないUNAVAILABLEにする',
      async (_name, scenario) => {
        const { service, saved, calls } = setup(scenario);

        const error = await failureOf(service.request(command()));

        expect(error.code).toBe('UNAVAILABLE');
        expect(saved).toEqual([]);
        expect(
          calls.filter((call) => call === 'begin').length,
        ).toBeLessThanOrEqual(1);
        expect(error.cause).toBeUndefined();
        expect(error.message).not.toContain(actorSubject);
        expect(error.message).not.toContain(groupId);
      },
    );
  });
});
