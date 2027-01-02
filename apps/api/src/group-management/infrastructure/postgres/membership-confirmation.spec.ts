import { describe, expect, it, vi } from 'vitest';

import type { GroupPolicyDigestPort } from '../../application/group-policy-digest.js';
import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  ParticipantId,
  UtcInstant,
} from '../../domain/group.js';
import {
  ExpenseMembershipUnavailable,
  PostgresExpenseChangeMembership,
  PostgresExpenseDetailViewingMembership,
  PostgresExpenseRegistrationMembership,
  PostgresExpenseViewingMembership,
  type ExpenseMembershipIntegritySignal,
} from './expense-membership-confirmation.js';
import { encodeGroupRecordPayload } from './group-record-payload.js';
import type { GroupSqlQuery } from './group-storage-contracts.js';
import {
  PostgresSettlementOperationMembership,
  PostgresSettlementViewingMembership,
  SettlementMembershipUnavailable,
  type SettlementMembershipIntegritySignal,
} from './settlement-membership-confirmation.js';

const GROUP_ID = '00000000-0000-4000-8000-000000383001';
const PARTICIPANT_ID = '00000000-0000-4000-8000-000000383002';
const ACTOR = 'expense-383-actor';
const activeGroup = Group.create({
  id: GroupId.from(GROUP_ID),
  creatorSubject: ActorSubject.from(ACTOR),
  initialParticipantId: ParticipantId.from(PARTICIPANT_ID),
  createdAt: UtcInstant.from(new Date('2026-12-01T00:00:00.000Z')),
});
const closingGroup = activeGroup.startClosing({
  actorSubject: ActorSubject.from(ACTOR),
  closeIntentId: CloseIntentId.from('00000000-0000-4000-8000-000000383003'),
  cutoff: UtcInstant.from(new Date('2026-12-02T00:00:00.000Z')),
}).group;
const digestOf = (bytes: unknown, digestKeyVersion = 'access-v1') =>
  ({ digest: bytes, digestKeyVersion }) as never;

type IntegritySignal =
  ExpenseMembershipIntegritySignal | SettlementMembershipIntegritySignal;
type Step = 'index' | 'lock' | 'recheck' | 'load' | 'decrypt';

/** query 1つだけを貸すFake。発行した順と、`failAt`で止めた段階を確かめる。 */
const setup = (
  options: Readonly<{
    group?: Group;
    indexed?: boolean;
    locked?: boolean;
    stillIndexed?: boolean;
    lockedVersion?: string;
    failAt?: Step;
    digest?: GroupPolicyDigestPort['digest'];
    onDeniedIndexHit?: (signal: IntegritySignal) => void;
  }> = {},
) => {
  const group = options.group ?? activeGroup;
  const steps: Step[] = [];
  const statements: string[] = [];
  const reach = (step: Step) => {
    steps.push(step);
    if (options.failAt === step) throw new Error(`${step} ${ACTOR}`);
  };
  const row = {
    group_id: GROUP_ID,
    logical_record_id: GROUP_ID,
    aggregate_version: '1',
    access_policy_version: String(group.accessPolicyVersion),
    envelope_version: 1,
    algorithm_id: 'AES-256-GCM',
    schema_version: '1',
    key_version: 'data-v1',
  };
  const rowsFor = (sql: string): readonly unknown[] => {
    if (sql.includes('group_actor_access_index')) {
      const first = !steps.includes('index');
      reach(first ? 'index' : 'recheck');
      return ((first ? options.indexed : options.stillIndexed) ?? true)
        ? [{}]
        : [];
    }
    if (sql.includes('FOR SHARE')) {
      reach('lock');
      return (options.locked ?? true)
        ? [{ ...row, aggregate_version: options.lockedVersion ?? '1' }]
        : [];
    }
    reach('load');
    return [row];
  };
  const query: GroupSqlQuery = {
    query: (sql: string) => {
      statements.push(sql.trim());
      return Promise.resolve()
        .then(() => rowsFor(sql))
        .then((rows) => ({ rows }) as never);
    },
  };
  const digest = vi.fn(
    options.digest ?? (() => Promise.resolve(digestOf(new Uint8Array([1])))),
  );
  const onDeniedIndexHit = vi.fn(options.onDeniedIndexHit ?? (() => {}));
  const dependencies = {
    codec: {
      open: () =>
        Promise.resolve().then(() => {
          reach('decrypt');
          return encodeGroupRecordPayload(group);
        }),
    },
    encodeAad: () => new Uint8Array(),
    accessIndexDigests: { digest },
    onDeniedIndexHit,
  };
  return {
    query,
    steps,
    statements,
    digest,
    onDeniedIndexHit,
    registration: new PostgresExpenseRegistrationMembership(dependencies),
    viewing: new PostgresExpenseViewingMembership(dependencies),
    change: new PostgresExpenseChangeMembership(dependencies),
    detail: new PostgresExpenseDetailViewingMembership(dependencies),
    settlementOperation: new PostgresSettlementOperationMembership(
      dependencies,
    ),
    settlementViewing: new PostgresSettlementViewingMembership(dependencies),
  };
};

const input = { groupId: GROUP_ID, actorSubject: ACTOR };
const strangerInput = { groupId: GROUP_ID, actorSubject: 'expense-383-other' };
const failureOf = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a failure');
};
const expense = {
  unavailable: ExpenseMembershipUnavailable,
  message: 'Expense membership is unavailable',
  deniedIndexHit: 'ExpenseMembershipDeniedIndexHit',
};
const settlement = {
  unavailable: SettlementMembershipUnavailable,
  message: 'Settlement membership is unavailable',
  deniedIndexHit: 'SettlementMembershipDeniedIndexHit',
};

describe.each([
  ['registration', expense],
  ['viewing', expense],
  ['change', expense],
  ['detail', expense],
  ['settlementOperation', settlement],
  ['settlementViewing', settlement],
] as const)(
  '在籍確認の準備と順序（%s）',
  (purpose, { unavailable, message, deniedIndexHit }) => {
    const expectOpaque = (error: Error) => {
      expect(error).toBeInstanceOf(unavailable);
      expect(error.message).toBe(message);
      expect(error.cause).toBeUndefined();
    };
    const allSteps: Step[] = ['index', 'lock', 'recheck', 'load', 'decrypt'];

    it('Group単位のaccess索引の用途で、確認より前にdigestを1回だけ求める', async () => {
      const context = setup();
      const prepared = await context[purpose].prepare(input);

      expect(context.steps).toEqual([]);
      await prepared.confirm(context.query);
      expect(context.digest).toHaveBeenCalledTimes(1);
      expect(context.digest.mock.calls[0]?.[0]).toMatchObject({
        purpose: 'group-actor-access-index/v1',
        groupId: GROUP_ID,
      });
    });

    it.each([
      ['鍵の失敗', () => Promise.reject(new Error(`kms ${ACTOR}`))],
      ['空のdigest', () => Promise.resolve(digestOf(new Uint8Array()))],
      [
        '不正な鍵版',
        () => Promise.resolve(digestOf(new Uint8Array([1]), 'bad version')),
      ],
    ])('%sは準備を失敗させ、索引のmissと扱わない', async (_, digest) => {
      expectOpaque(await failureOf(setup({ digest })[purpose].prepare(input)));
    });

    it('不正なGroupIdは、digestを求めずに準備を失敗させる', async () => {
      const context = setup();

      expectOpaque(
        await failureOf(
          context[purpose].prepare({ ...input, groupId: 'not-a-uuid' }),
        ),
      );
      expect(context.digest).not.toHaveBeenCalled();
    });

    it('索引照会 → Lock → 索引の再照合 → 復号の順に、SELECTだけを発行する', async () => {
      const context = setup();
      const prepared = await context[purpose].prepare(input);

      await expect(prepared.confirm(context.query)).resolves.toMatchObject({
        kind: 'Confirmed',
      });
      expect(context.steps).toEqual(allSteps);
      expect(context.statements.every((sql) => /^SELECT\b/.test(sql))).toBe(
        true,
      );
    });

    it.each([
      ['索引のmiss', { indexed: false }, ['index']],
      ['Lock待ちの間のGroupの削除', { locked: false }, ['index', 'lock']],
      [
        'Lock後の索引行の消滅',
        { stillIndexed: false },
        ['index', 'lock', 'recheck'],
      ],
    ])(
      '%sでは、そこで止めて復号も通知もせずNotAvailableを返す',
      async (_, options, steps) => {
        const context = setup(options);
        const prepared = await context[purpose].prepare(input);

        const result = await prepared.confirm(context.query);

        expect(result).toEqual({ kind: 'NotAvailable' });
        expect(context.steps).toEqual(steps);
        expect(context.onDeniedIndexHit).not.toHaveBeenCalled();
      },
    );

    it.each(allSteps)(
      '%sの障害はNotAvailableにせず、入力も元の例外も含まない例外にする',
      async (failAt) => {
        const context = setup({ failAt });
        const prepared = await context[purpose].prepare(input);

        expectOpaque(await failureOf(prepared.confirm(context.query)));
      },
    );

    it.each(['2', '0', 'x'])(
      'Lockした版%sが復号したGroupの版と合わなければ例外にする',
      async (lockedVersion) => {
        const context = setup({ lockedVersion });
        const prepared = await context[purpose].prepare(input);

        expectOpaque(await failureOf(prepared.confirm(context.query)));
      },
    );

    it('索引行が残るのに対象者でなければ、固定の種別とgroupIdだけを通知してNotAvailableを返す', async () => {
      const context = setup();
      const prepared = await context[purpose].prepare(strangerInput);

      await expect(prepared.confirm(context.query)).resolves.toEqual({
        kind: 'NotAvailable',
      });
      expect(context.onDeniedIndexHit.mock.calls).toEqual([
        [{ kind: deniedIndexHit, groupId: GROUP_ID }],
      ]);
    });

    it('通知先の失敗は例外にする', async () => {
      const context = setup({
        onDeniedIndexHit: () => {
          throw new Error(`sink ${ACTOR}`);
        },
      });
      const prepared = await context[purpose].prepare(strangerInput);

      expectOpaque(await failureOf(prepared.confirm(context.query)));
    });
  },
);

describe('用途ごとの結果', () => {
  it('登録はActive参加者の全員を、参照は閲覧できる事実だけを返す', async () => {
    const { registration, viewing } = setup();

    await expect(
      registration.prepare(input).then((p) => p.confirm(setup().query)),
    ).resolves.toEqual({
      kind: 'Confirmed',
      participants: [{ participantId: PARTICIPANT_ID, joinOrder: 1 }],
    });
    await expect(
      viewing.prepare(input).then((p) => p.confirm(setup().query)),
    ).resolves.toEqual({ kind: 'Confirmed' });
  });

  it('Closing中のActive参加者の登録は、索引の不整合ではないので通知せずに断る', async () => {
    const { registration, viewing, query, onDeniedIndexHit } = setup({
      group: closingGroup,
    });

    await expect(
      registration.prepare(input).then((p) => p.confirm(query)),
    ).resolves.toEqual({ kind: 'NotAvailable' });
    await expect(
      viewing
        .prepare(input)
        .then((p) => p.confirm(setup({ group: closingGroup }).query)),
    ).resolves.toEqual({ kind: 'Confirmed' });
    expect(onDeniedIndexHit).not.toHaveBeenCalled();
  });

  it('変更は本人の参照とOwnerかを、詳細はOwnerかとActiveかを返す', async () => {
    const { change, detail } = setup();

    await expect(
      change.prepare(input).then((p) => p.confirm(setup().query)),
    ).resolves.toEqual({
      kind: 'Confirmed',
      participantId: PARTICIPANT_ID,
      joinOrder: 1,
      isCurrentOwner: true,
    });
    await expect(
      detail.prepare(input).then((p) => p.confirm(setup().query)),
    ).resolves.toEqual({
      kind: 'Confirmed',
      isCurrentOwner: true,
      isGroupActive: true,
    });
  });

  it('Closing中のOwnerの変更は、索引の不整合ではないので通知せずに断る', async () => {
    const { change, query, onDeniedIndexHit } = setup({ group: closingGroup });

    await expect(
      change.prepare(input).then((p) => p.confirm(query)),
    ).resolves.toEqual({ kind: 'NotAvailable' });
    expect(onDeniedIndexHit).not.toHaveBeenCalled();
  });

  it('精算の操作は本人の参照とOwnerかを、参照はさらにGroupがActiveかを返す', async () => {
    const { settlementOperation, settlementViewing } = setup();

    await expect(
      settlementOperation.prepare(input).then((p) => p.confirm(setup().query)),
    ).resolves.toEqual({
      kind: 'Confirmed',
      participantId: PARTICIPANT_ID,
      joinOrder: 1,
      isCurrentOwner: true,
    });
    await expect(
      settlementViewing.prepare(input).then((p) => p.confirm(setup().query)),
    ).resolves.toEqual({
      kind: 'Confirmed',
      participantId: PARTICIPANT_ID,
      joinOrder: 1,
      isOwner: true,
      isGroupActive: true,
    });
  });

  it('Closing中のOwnerの精算の操作は、索引の不整合ではないので通知せずに断る', async () => {
    const { settlementOperation, query, onDeniedIndexHit } = setup({
      group: closingGroup,
    });

    await expect(
      settlementOperation.prepare(input).then((p) => p.confirm(query)),
    ).resolves.toEqual({ kind: 'NotAvailable' });
    expect(onDeniedIndexHit).not.toHaveBeenCalled();
  });
});
