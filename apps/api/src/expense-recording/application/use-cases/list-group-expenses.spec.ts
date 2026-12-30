import { describe, expect, it } from 'vitest';

import { GroupExpense } from '../../domain/group-expense.js';
import type { ExpenseRegistration } from '../expense-registration-store.js';
import type {
  ExpenseViewingMembership,
  ExpenseViewingMembershipPort,
} from '../expense-viewing-membership-port.js';
import type {
  GroupExpenseListReadPort,
  GroupExpenseListReadRequest,
  GroupExpenseListReadResult,
} from '../group-expense-list-read-port.js';
import {
  ListGroupExpensesApplicationError,
  ListGroupExpensesService,
  type ListGroupExpensesQuery,
} from './list-group-expenses.js';

const groupId = '11111111-1111-4111-8111-111111111111';
const expenseId = '22222222-2222-4222-8222-222222222222';
const actorSubject = 'actor-sample';

/** 貸し出すquery能力の代わり。Use Caseが中身に触れず同じ参照を渡すことを確かめる。 */
type FakeQuery = Readonly<{ transaction: number }>;
const lentQuery: FakeQuery = Object.freeze({ transaction: 1 });

const registration = (
  description: string | null = '架空の食材',
): ExpenseRegistration => ({
  expense: GroupExpense.register({
    id: expenseId,
    groupId,
    sourceOwnerSubject: 'actor-registrant',
    occurredOn: '2026-12-24',
    amount: 1001,
    description,
    payerParticipantId: 'participant-b',
    participants: [
      { participantId: 'participant-a', joinOrder: 3, percentage: 50 },
      { participantId: 'participant-b', joinOrder: 1, percentage: 50 },
      { participantId: 'participant-c', joinOrder: 2, percentage: 0 },
    ],
  }),
  registeredAt: '2026-12-25T03:04:05.678Z',
});

const emptyPage: GroupExpenseListReadResult = {
  kind: 'Read',
  registrations: [],
  hasMore: false,
};

const setup = (
  scenario: Readonly<{
    page?: GroupExpenseListReadResult | Error;
    membership?: ExpenseViewingMembership;
    prepareFails?: boolean;
  }> = {},
) => {
  const calls: string[] = [];
  const prepared: unknown[] = [];
  const requests: GroupExpenseListReadRequest[] = [];
  const lent: FakeQuery[] = [];
  const membership: ExpenseViewingMembershipPort<FakeQuery> = {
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
          return Promise.resolve(scenario.membership ?? { kind: 'Confirmed' });
        },
      });
    },
  };
  const reader: GroupExpenseListReadPort<FakeQuery> = {
    async read(request, confirmViewing) {
      calls.push('read');
      requests.push(request);
      const { kind } = await confirmViewing(lentQuery);
      if (kind === 'NotAvailable') return { kind: 'NotViewable' };
      const page = scenario.page ?? emptyPage;
      if (page instanceof Error) throw page;
      return page;
    },
  };
  return {
    service: new ListGroupExpensesService(reader, membership),
    calls,
    prepared,
    requests,
    lent,
  };
};

const failureOf = async (
  promise: Promise<unknown>,
): Promise<ListGroupExpensesApplicationError> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ListGroupExpensesApplicationError);
  return error as ListGroupExpensesApplicationError;
};

describe('ListGroupExpensesService', () => {
  it('登録時の値から項目を作り、割合を参加順に並べ、登録者を返さない', async () => {
    const { service } = setup({
      page: { kind: 'Read', registrations: [registration()], hasMore: true },
    });

    // toStrictEqualで、登録者などの余分な項目がないことも確かめる。
    await expect(
      service.list({ actorSubject, groupId }),
    ).resolves.toStrictEqual({
      items: [
        {
          expenseId,
          occurredOn: '2026-12-24',
          registeredAt: '2026-12-25T03:04:05.678Z',
          amount: 1001,
          description: '架空の食材',
          payer: { participantId: 'participant-b', joinOrder: 1 },
          allocations: [
            {
              participant: { participantId: 'participant-b', joinOrder: 1 },
              percentage: 50,
              burden: 501,
            },
            {
              participant: { participantId: 'participant-c', joinOrder: 2 },
              percentage: 0,
              burden: 0,
            },
            {
              participant: { participantId: 'participant-a', joinOrder: 3 },
              percentage: 50,
              burden: 500,
            },
          ],
          status: 'Registered',
          isCorrected: false,
        },
      ],
      hasMore: true,
    });
  });

  it('訂正・取消した支出は、現在の内容と状態を返し、渡された並びを変えない', async () => {
    const at = new Date('2026-12-26T00:00:00.000Z');
    const actor = {
      subject: 'actor-registrant',
      participantId: 'participant-b',
      joinOrder: 1,
      isCurrentOwner: false,
    };
    const { expense, registeredAt } = registration();
    const corrected = expense.correctBeforeSettlement({
      actor,
      at,
      expectedVersion: 1,
      reason: null,
      occurredOn: '2026-12-24',
      amount: 2000,
      description: null,
      payerParticipantId: 'participant-b',
      percentages: [
        { participantId: 'participant-a', percentage: 50 },
        { participantId: 'participant-b', percentage: 50 },
        { participantId: 'participant-c', percentage: 0 },
      ],
    });
    const cancel = (target: GroupExpense) =>
      target.cancelBeforeSettlement({
        actor,
        at,
        expectedVersion: target.version,
        reason: null,
      });
    const { service } = setup({
      page: {
        kind: 'Read',
        registrations: [
          cancel(corrected),
          expense,
          cancel(expense),
          corrected,
        ].map((each) => ({ expense: each, registeredAt })),
        hasMore: false,
      },
    });

    const { items } = await service.list({ actorSubject, groupId });

    expect(
      items.map(({ amount, status, isCorrected }) => ({
        amount,
        status,
        isCorrected,
      })),
    ).toEqual([
      { amount: 2000, status: 'Cancelled', isCorrected: true },
      { amount: 1001, status: 'Registered', isCorrected: false },
      { amount: 1001, status: 'Cancelled', isCorrected: false },
      { amount: 2000, status: 'Registered', isCorrected: true },
    ]);
  });

  it('内容のない支出はnullで返す', async () => {
    const { service } = setup({
      page: {
        kind: 'Read',
        registrations: [registration(null)],
        hasMore: false,
      },
    });

    const { items } = await service.list({ actorSubject, groupId });

    expect(items[0]?.description).toBeNull();
  });

  it('在籍確認を準備してから読取を始め、借りた能力をそのまま1回だけ渡す', async () => {
    const { service, calls, prepared, lent } = setup();

    await service.list({ actorSubject, groupId });

    expect(calls).toEqual(['prepare', 'read', 'confirm']);
    expect(prepared).toEqual([{ groupId, actorSubject }]);
    expect(lent).toHaveLength(1);
    expect(lent[0]).toBe(lentQuery);
  });

  it.each<[string, Partial<ListGroupExpensesQuery>, string | null]>([
    ['省略', {}, null],
    ['null', { after: null }, null],
    ['支出ID', { after: expenseId }, expenseId],
  ])('afterが%sのとき、20件を要求する', async (_, query, after) => {
    const { service, requests } = setup();

    await service.list({ actorSubject, groupId, ...query });

    expect(requests).toEqual([{ groupId, after, limit: 20 }]);
  });

  it.each([
    ['空文字', ''],
    ['大文字のUUID', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'],
    ['v4でないUUID', '11111111-1111-1111-8111-111111111111'],
    ['後ろに改行のあるUUID', `${groupId}\n`],
    ['文字列でない値', 1 as unknown as string],
  ])(
    'groupIdまたはafterが%sなら、I/Oの前にINVALID_INPUTにする',
    async (_, value) => {
      const { service, calls } = setup();

      for (const query of [{ groupId: value }, { groupId, after: value }]) {
        const failure = await failureOf(
          service.list({ actorSubject, ...query }),
        );
        expect(failure.code).toBe('INVALID_INPUT');
      }
      expect(calls).toEqual([]);
    },
  );

  it('閲覧できなければ、afterの有無によらず同じNOT_FOUNDにする', async () => {
    const { service } = setup({ membership: { kind: 'NotAvailable' } });

    const failures = await Promise.all(
      [undefined, expenseId].map((after) =>
        failureOf(service.list({ actorSubject, groupId, after })),
      ),
    );

    expect(failures[0]?.code).toBe('NOT_FOUND');
    expect(failures[1]).toEqual(failures[0]);
  });

  it('afterがGroupの支出でなければINVALID_INPUTにする', async () => {
    const { service } = setup({ page: { kind: 'AfterNotFound' } });

    const failure = await failureOf(
      service.list({ actorSubject, groupId, after: expenseId }),
    );

    expect(failure.code).toBe('INVALID_INPUT');
  });

  it.each([
    ['在籍確認の準備', { prepareFails: true }],
    ['読取', { page: new Error(`read failure ${actorSubject}`) }],
  ])('%sの障害は、元の例外を含めずUNAVAILABLEにする', async (_, scenario) => {
    const { service } = setup(scenario);

    const failure = await failureOf(service.list({ actorSubject, groupId }));

    expect(failure.code).toBe('UNAVAILABLE');
    expect(failure.cause).toBeUndefined();
    expect(failure.message).not.toContain(actorSubject);
  });
});
