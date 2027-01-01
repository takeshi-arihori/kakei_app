import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { ChangeManualExpenseService } from '../src/expense-recording/application/use-cases/change-manual-expense.js';
import { GetGroupExpenseService } from '../src/expense-recording/application/use-cases/get-group-expense.js';
import { ListGroupExpensesService } from '../src/expense-recording/application/use-cases/list-group-expenses.js';
import { RegisterManualExpenseService } from '../src/expense-recording/application/use-cases/register-manual-expense.js';
import { PostgresExpenseChangeStore } from '../src/expense-recording/infrastructure/postgres/postgres-expense-change-store.js';
import { PostgresExpenseRegistrationStore } from '../src/expense-recording/infrastructure/postgres/postgres-expense-registration-store.js';
import { PostgresGroupExpenseDetailReader } from '../src/expense-recording/infrastructure/postgres/postgres-group-expense-detail-reader.js';
import { PostgresGroupExpenseListReader } from '../src/expense-recording/infrastructure/postgres/postgres-group-expense-list-reader.js';
import type { ExpenseRecordingGraphQLUseCases } from '../src/expense-recording/presentation/graphql/expense-recording-resolvers.js';
import {
  PostgresExpenseChangeMembership,
  PostgresExpenseDetailViewingMembership,
  PostgresExpenseRegistrationMembership,
  PostgresExpenseViewingMembership,
} from '../src/group-management/infrastructure/postgres/expense-membership-confirmation.js';
import { createProtectedRecordCodec } from '../src/shared/infrastructure/protected-record/index.js';
import type { ExpenseRecordingDevelopmentKeys } from './expense-recording-development-keys.js';
import { createGroupManagementDevelopmentRecords } from './group-management-development-composition.js';
import type { GroupManagementDevelopmentKeys } from './group-management-development-keys.js';

/**
 * 支出の障害と不整合の通知。`code`はLogへ出す固定Codeを兼ねる。在籍の不整合だけが、対象を特定する
 * RandomなGroup IDを持つ。操作者、支出の値、元の例外は含めない。
 *
 * - `EXPENSE_REGISTRATION_UNAVAILABLE`: 登録の障害、または結果不明
 * - `EXPENSE_CHANGE_UNAVAILABLE`: 訂正・取消の障害（読めない支出を含む）、または結果不明
 * - `EXPENSE_LIST_UNAVAILABLE`: 一覧の接続・SQL・在籍確認の障害
 * - `EXPENSE_DETAIL_UNAVAILABLE`: 1件の詳細の接続・SQL・在籍確認の障害
 * - `EXPENSE_RECORD_UNAVAILABLE`: 一覧か詳細で、復号・検証できない支出がある
 * - `EXPENSE_MEMBERSHIP_UNAVAILABLE`: 接続を取る前の、在籍確認の準備（鍵）の障害
 * - `EXPENSE_MEMBERSHIP_INTEGRITY_ALERT`: 索引の行が残るのに、閲覧の対象者でない
 */
export type ExpenseDevelopmentSignal =
  | Readonly<{
      code:
        | 'EXPENSE_REGISTRATION_UNAVAILABLE'
        | 'EXPENSE_CHANGE_UNAVAILABLE'
        | 'EXPENSE_LIST_UNAVAILABLE'
        | 'EXPENSE_DETAIL_UNAVAILABLE'
        | 'EXPENSE_RECORD_UNAVAILABLE'
        | 'EXPENSE_MEMBERSHIP_UNAVAILABLE';
    }>
  | Readonly<{ code: 'EXPENSE_MEMBERSHIP_INTEGRITY_ALERT'; groupId: string }>;

/**
 * 在籍確認の準備の障害を知らせる。準備は保存・読取のAdapterの外で行うので、Adapterの通知には出ない。
 * 不在のGroupは障害にならないので、この通知はGroupの有無を表さない。
 */
const alertingPreparation = <Input, Prepared>(
  membership: Readonly<{ prepare(input: Input): Promise<Prepared> }>,
  onUnavailable: () => void,
) =>
  Object.freeze({
    prepare: async (input: Input): Promise<Prepared> => {
      try {
        return await membership.prepare(input);
      } catch (error) {
        onUnavailable();
        throw error;
      }
    },
  });

/**
 * 開発用Compositionが`createApp`へ注入する、支出のUse Caseを組み立てる（ADR
 * development-composition-expense-recording）。Expense Recordingの在籍確認のPortと
 * Group ManagementのAdapterを、ここだけでつなぐ。
 * @param options 業務Pool、使い捨ての支出とGroupの鍵、通知先。通知先は、Transactionの中からも
 *   呼ぶので、同期で短時間に終えること。
 * @returns 登録、一覧、訂正・取消、詳細のUse Case。
 */
export const createExpenseRecordingDevelopmentUseCases = (
  options: Readonly<{
    pool: Pool;
    keys: ExpenseRecordingDevelopmentKeys;
    groupKeys: GroupManagementDevelopmentKeys;
    onSignal: (signal: ExpenseDevelopmentSignal) => void;
  }>,
): ExpenseRecordingGraphQLUseCases => {
  const { pool, keys, onSignal } = options;
  const { codec, encodeAad, accessIndexDigests } =
    createGroupManagementDevelopmentRecords(options.groupKeys);
  const membership = {
    codec,
    encodeAad,
    accessIndexDigests,
    onDeniedIndexHit: ({ groupId }: { groupId: string }) =>
      onSignal({ code: 'EXPENSE_MEMBERSHIP_INTEGRITY_ALERT', groupId }),
  };
  const onPreparationUnavailable = () =>
    onSignal({ code: 'EXPENSE_MEMBERSHIP_UNAVAILABLE' });
  const expenseCodec = createProtectedRecordCodec({ keyPort: keys.recordKeys });

  const registrations = new RegisterManualExpenseService(
    new PostgresExpenseRegistrationStore({
      pool,
      codec: expenseCodec,
      operationDigestKeys: keys.operationDigestKeys,
      onUnavailable: () =>
        onSignal({ code: 'EXPENSE_REGISTRATION_UNAVAILABLE' }),
    }),
    alertingPreparation(
      new PostgresExpenseRegistrationMembership(membership),
      onPreparationUnavailable,
    ),
    // IDはServerがCSPRNGのUUIDv4で生成し、Clientに選ばせない。
    { now: () => new Date(), nextExpenseId: randomUUID },
  );
  const lists = new ListGroupExpensesService(
    new PostgresGroupExpenseListReader({
      pool,
      codec: expenseCodec,
      onUnavailable: ({ kind }) =>
        onSignal({
          code:
            kind === 'ExpenseRecordUnavailable'
              ? 'EXPENSE_RECORD_UNAVAILABLE'
              : 'EXPENSE_LIST_UNAVAILABLE',
        }),
    }),
    alertingPreparation(
      new PostgresExpenseViewingMembership(membership),
      onPreparationUnavailable,
    ),
  );
  const changes = new ChangeManualExpenseService(
    new PostgresExpenseChangeStore({
      pool,
      codec: expenseCodec,
      operationDigestKeys: keys.operationDigestKeys,
      onUnavailable: () => onSignal({ code: 'EXPENSE_CHANGE_UNAVAILABLE' }),
    }),
    alertingPreparation(
      new PostgresExpenseChangeMembership(membership),
      onPreparationUnavailable,
    ),
    { now: () => new Date() },
  );
  const details = new GetGroupExpenseService(
    new PostgresGroupExpenseDetailReader({
      pool,
      codec: expenseCodec,
      onUnavailable: ({ kind }) =>
        onSignal({
          code:
            kind === 'ExpenseRecordUnavailable'
              ? 'EXPENSE_RECORD_UNAVAILABLE'
              : 'EXPENSE_DETAIL_UNAVAILABLE',
        }),
    }),
    alertingPreparation(
      new PostgresExpenseDetailViewingMembership(membership),
      onPreparationUnavailable,
    ),
  );
  return Object.freeze({
    registrations: Object.freeze({
      register: registrations.register.bind(registrations),
    }),
    lists: Object.freeze({ list: lists.list.bind(lists) }),
    revisions: Object.freeze({
      changes: Object.freeze({
        correct: changes.correct.bind(changes),
        cancel: changes.cancel.bind(changes),
      }),
      details: Object.freeze({ get: details.get.bind(details) }),
    }),
  });
};
