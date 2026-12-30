import { describe, expect, it } from 'vitest';

import { GroupExpense } from '../../domain/group-expense.js';
import type {
  ExpenseDetailViewingMembership,
  ExpenseDetailViewingMembershipPort,
} from '../expense-detail-viewing-membership-port.js';
import type {
  GroupExpenseDetailReadPort,
  GroupExpenseDetailReadRequest,
} from '../group-expense-detail-read-port.js';
import {
  GetGroupExpenseApplicationError,
  GetGroupExpenseService,
} from './get-group-expense.js';

const groupId = '11111111-1111-4111-8111-111111111111';
const expenseId = '22222222-2222-4222-8222-222222222222';
const registrant = 'actor-registrant';
const ownerSubject = 'actor-owner';
const registeredAt = '2026-12-25T03:04:05.678Z';

type FakeQuery = Readonly<{ transaction: number }>;
const lentQuery: FakeQuery = Object.freeze({ transaction: 1 });

const registered = () =>
  GroupExpense.register({
    id: expenseId,
    groupId,
    sourceOwnerSubject: registrant,
    occurredOn: '2026-12-24',
    amount: 1001,
    description: '架空の食材',
    payerParticipantId: 'participant-b',
    participants: [
      { participantId: 'participant-a', joinOrder: 3, percentage: 50 },
      { participantId: 'participant-b', joinOrder: 1, percentage: 50 },
    ],
  });
/** 再参加した登録者。登録時とは別の参加者番号を持つ。 */
const rejoined = {
  subject: registrant,
  participantId: 'participant-d',
  joinOrder: 4,
  isCurrentOwner: false,
};
const owner = {
  subject: ownerSubject,
  participantId: 'participant-a',
  joinOrder: 3,
  isCurrentOwner: true,
};
const correct = (expense: GroupExpense, amount: number) =>
  expense.correctBeforeSettlement({
    actor: rejoined,
    at: new Date('2026-12-26T00:00:00.000Z'),
    expectedVersion: expense.version,
    reason: '架空の理由',
    occurredOn: '2026-12-23',
    amount,
    description: null,
    payerParticipantId: 'participant-a',
    percentages: [
      { participantId: 'participant-a', percentage: 100 },
      { participantId: 'participant-b', percentage: 0 },
    ],
  });
const cancel = (expense: GroupExpense) =>
  expense.cancelBeforeSettlement({
    actor: owner,
    at: new Date('2026-12-27T00:00:00.000Z'),
    expectedVersion: expense.version,
    reason: null,
  });

const viewer = (isCurrentOwner = false, isGroupActive = true) =>
  ({ kind: 'Confirmed', isCurrentOwner, isGroupActive }) as const;

const setup = (
  scenario: Readonly<{
    expense?: GroupExpense | Error;
    membership?: ExpenseDetailViewingMembership;
    prepareFails?: boolean;
  }> = {},
) => {
  const calls: string[] = [];
  const prepared: unknown[] = [];
  const requests: GroupExpenseDetailReadRequest[] = [];
  const lent: FakeQuery[] = [];
  const membership: ExpenseDetailViewingMembershipPort<FakeQuery> = {
    prepare(input) {
      calls.push('prepare');
      prepared.push(input);
      if (scenario.prepareFails)
        return Promise.reject(new Error(`key failure ${registrant}`));
      return Promise.resolve({
        confirm: (query) => {
          calls.push('confirm');
          lent.push(query);
          return Promise.resolve(scenario.membership ?? viewer());
        },
      });
    },
  };
  const reader: GroupExpenseDetailReadPort<FakeQuery> = {
    async read(request, confirmViewing) {
      calls.push('read');
      requests.push(request);
      const confirmed = await confirmViewing(lentQuery);
      if (scenario.expense instanceof Error) throw scenario.expense;
      if (confirmed.kind === 'NotAvailable' || scenario.expense === undefined)
        return { kind: 'NotFound' };
      return {
        kind: 'Read',
        registration: { expense: scenario.expense, registeredAt },
        viewer: confirmed,
      };
    },
  };
  return {
    service: new GetGroupExpenseService(reader, membership),
    calls,
    prepared,
    requests,
    lent,
  };
};

const get = (
  scenario: Parameters<typeof setup>[0],
  actorSubject = registrant,
) => setup(scenario).service.get({ actorSubject, groupId, expenseId });

const failureOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(GetGroupExpenseApplicationError);
  return error as GetGroupExpenseApplicationError;
};

describe('GetGroupExpenseService', () => {
  const participantA = { participantId: 'participant-a', joinOrder: 3 };
  const participantB = { participantId: 'participant-b', joinOrder: 1 };
  const initial = {
    occurredOn: '2026-12-24',
    amount: 1001,
    description: '架空の食材',
    payer: participantB,
    allocations: [
      { participant: participantB, percentage: 50, burden: 501 },
      { participant: participantA, percentage: 50, burden: 500 },
    ],
  };
  const revised = {
    occurredOn: '2026-12-23',
    amount: 3000,
    description: null,
    payer: participantA,
    allocations: [
      { participant: participantB, percentage: 0, burden: 0 },
      { participant: participantA, percentage: 100, burden: 3000 },
    ],
  };
  const registration = {
    ...initial,
    version: 1,
    kind: 'Registered',
    at: registeredAt,
    actor: null,
    reason: null,
  };

  it('登録だけの支出は、現在の内容と、操作者のない登録の版だけを返す', async () => {
    // toStrictEqualで、登録者などの余分な項目がないことも確かめる。
    await expect(get({ expense: registered() })).resolves.toStrictEqual({
      expense: {
        ...initial,
        expenseId,
        registeredAt,
        status: 'Registered',
        isCorrected: false,
      },
      version: 1,
      viewerCanCorrect: true,
      viewerCanCancel: true,
      revisions: [registration],
    });
  });

  it('訂正・取消した支出は、各版の内容と操作した時点の参加者番号を、版の昇順に返す', async () => {
    const detail = await get({ expense: cancel(correct(registered(), 3000)) });

    expect(detail).toStrictEqual({
      expense: {
        ...revised,
        expenseId,
        registeredAt,
        status: 'Cancelled',
        isCorrected: true,
      },
      version: 3,
      viewerCanCorrect: false,
      viewerCanCancel: false,
      revisions: [
        registration,
        {
          ...revised,
          version: 2,
          kind: 'Corrected',
          at: '2026-12-26T00:00:00.000Z',
          actor: { participantId: 'participant-d', joinOrder: 4 },
          reason: '架空の理由',
        },
        {
          ...revised,
          version: 3,
          kind: 'Cancelled',
          at: '2026-12-27T00:00:00.000Z',
          actor: participantA,
          reason: null,
        },
      ],
    });
    const published = JSON.stringify(detail);
    expect(published).not.toContain(registrant);
    expect(published).not.toContain(ownerSubject);
  });

  it.each<[string, string, ReturnType<typeof viewer>, boolean]>([
    ['登録者', registrant, viewer(), true],
    ['現在のOwner', ownerSubject, viewer(true), true],
    ['どちらでもない参加者', 'actor-other', viewer(), false],
    ['ActiveでないGroupの登録者', registrant, viewer(false, false), false],
    ['ActiveでないGroupのOwner', ownerSubject, viewer(true, false), false],
  ])('%sが訂正・取消できるかを返す', async (_, actor, membership, allowed) => {
    await expect(
      get({ expense: registered(), membership }, actor),
    ).resolves.toMatchObject({
      viewerCanCorrect: allowed,
      viewerCanCancel: allowed,
    });
  });

  it('訂正の上限に達しても、取消はできると返す', async () => {
    let expense = registered();
    for (let n = 1; n <= 50; n++) expense = correct(expense, 3000 + n);

    const detail = await get({ expense });

    expect(detail).toMatchObject({
      version: 51,
      viewerCanCorrect: false,
      viewerCanCancel: true,
    });
    expect(detail.revisions.map(({ version }) => version)).toEqual(
      Array.from({ length: 51 }, (_, n) => n + 1),
    );
  });

  it('在籍確認を準備してから読取を始め、借りた能力をそのまま1回だけ渡す', async () => {
    const { service, calls, prepared, requests, lent } = setup({
      expense: registered(),
    });

    await service.get({ actorSubject: registrant, groupId, expenseId });

    expect(calls).toEqual(['prepare', 'read', 'confirm']);
    expect(prepared).toEqual([{ groupId, actorSubject: registrant }]);
    expect(requests).toEqual([{ groupId, expenseId }]);
    expect(lent).toHaveLength(1);
    expect(lent[0]).toBe(lentQuery);
  });

  it.each([
    ['空文字', ''],
    ['大文字のUUID', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'],
    ['v4でないUUID', '11111111-1111-1111-8111-111111111111'],
    ['後ろに改行のあるUUID', `${groupId}\n`],
    ['文字列でない値', 1 as unknown as string],
  ])(
    'groupIdまたはexpenseIdが%sなら、I/Oの前にINVALID_INPUTにする',
    async (_, value) => {
      const { service, calls } = setup({ expense: registered() });
      const query = { actorSubject: registrant, groupId, expenseId };

      for (const invalid of [{ groupId: value }, { expenseId: value }]) {
        const failure = await failureOf(service.get({ ...query, ...invalid }));
        expect(failure.code).toBe('INVALID_INPUT');
      }
      expect(calls).toEqual([]);
    },
  );

  it('閲覧できない場合と、Groupにない支出を、同じNOT_FOUNDにする', async () => {
    const unavailable = await failureOf(
      get({
        expense: registered(),
        membership: { kind: 'NotAvailable' },
      }),
    );
    const missing = await failureOf(get({}));

    expect(unavailable.code).toBe('NOT_FOUND');
    expect(missing).toEqual(unavailable);
  });

  it.each([
    ['在籍確認の準備', { prepareFails: true }],
    ['読取', { expense: new Error(`read failure ${registrant}`) }],
  ])('%sの障害は、元の例外を含めずUNAVAILABLEにする', async (_, scenario) => {
    const failure = await failureOf(get(scenario));

    expect(failure.code).toBe('UNAVAILABLE');
    expect(failure.cause).toBeUndefined();
    expect(failure.message).not.toContain(registrant);
  });
});
