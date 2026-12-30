import type { GroupExpense } from '../../domain/group-expense.js';
import type { PreSettlementExpenseRevision } from '../../domain/pre-settlement-expense-revision.js';
import type { ExpenseDetailViewingMembershipPort } from '../expense-detail-viewing-membership-port.js';
import type {
  GroupExpenseDetailReadPort,
  GroupExpenseDetailReadResult,
} from '../group-expense-detail-read-port.js';
import {
  groupExpenseContentOf,
  groupExpenseItemOf,
  type GroupExpenseContent,
  type GroupExpenseListItem,
  type GroupExpenseParticipant,
} from './list-group-expenses.js';
import { isUuidV4 } from './manual-expense-input.js';

/** 支出1件の詳細のQuery。閲覧者以外はClientの入力で、Use Caseが検査する。 */
export type GetGroupExpenseQuery = Readonly<{
  /** 認証で確立した閲覧者。Clientの申告から作らない。 */
  actorSubject: string;
  /** 支出のGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** 読む支出。小文字canonicalのUUIDv4。 */
  expenseId: string;
}>;

/** 履歴の1つの版。内容は、操作で変わらなかった項目も含む。 */
export type GroupExpenseRevision = GroupExpenseContent &
  Readonly<{
    /** 1から始まる版。 */
    version: number;
    /** この版を作った操作。 */
    kind: 'Registered' | PreSettlementExpenseRevision['kind'];
    /** 操作のUTCの時刻（ISO 8601、ミリ秒）。 */
    at: string;
    /** 訂正・取消した人の、操作した時点の参加者。登録者は公開しないので、登録では`null`。 */
    actor: GroupExpenseParticipant | null;
    /** 入力のままの理由。理由なしと登録では`null`。 */
    reason: string | null;
  }>;

/** 支出1件の詳細。登録者と、操作者の安定した識別子は含めない。 */
export type GroupExpenseDetail = Readonly<{
  /** 現在の内容と状態。一覧の1件と同じ形。 */
  expense: GroupExpenseListItem;
  /** 現在の版。訂正・取消で、見ていた版として送る。 */
  version: number;
  /** 閲覧者が訂正できるか。読んだ時点の表示用で、操作のときに確かめ直す。 */
  viewerCanCorrect: boolean;
  /** 閲覧者が取り消せるか。扱いは`viewerCanCorrect`と同じ。 */
  viewerCanCancel: boolean;
  /** 版の昇順の履歴。先頭は登録。 */
  revisions: readonly GroupExpenseRevision[];
}>;

/**
 * 詳細の失敗の種類（ADR `manual-expense-correction-and-cancellation` §6）。
 *
 * - `INVALID_INPUT`: `groupId`・`expenseId`の形式の違反
 * - `NOT_FOUND`: 閲覧できないGroup、またはそのGroupにない支出（区別しない）
 * - `UNAVAILABLE`: 障害、または読めない支出
 */
export type GetGroupExpenseApplicationErrorCode =
  'INVALID_INPUT' | 'NOT_FOUND' | 'UNAVAILABLE';

const messages: Readonly<Record<GetGroupExpenseApplicationErrorCode, string>> =
  {
    INVALID_INPUT: 'The expense detail input is invalid',
    NOT_FOUND: 'The expense was not found',
    UNAVAILABLE: 'The expense detail is unavailable',
  };

/** 詳細の失敗。messageは固定で、入力値・識別子・元の例外を含めない。 */
export class GetGroupExpenseApplicationError extends Error {
  /**
   * @param code 失敗の種類。messageもこの値だけで決まる。
   */
  constructor(readonly code: GetGroupExpenseApplicationErrorCode) {
    super(messages[code]);
    this.name = 'GetGroupExpenseApplicationError';
  }
}

const revisionsOf = (
  expense: GroupExpense,
  registeredAt: string,
): readonly GroupExpenseRevision[] =>
  Object.freeze([
    Object.freeze({
      ...groupExpenseContentOf(expense.initialSnapshot),
      version: 1,
      kind: 'Registered',
      at: registeredAt,
      actor: null,
      reason: null,
    }),
    // 公開する項目だけを選ぶ。記録は操作者の安定した識別子を持つので、そのまま写さない。
    ...expense.preSettlementRevisions.map((revision) =>
      Object.freeze({
        ...groupExpenseContentOf(revision.after),
        version: revision.version,
        kind: revision.kind,
        at: revision.at,
        actor: Object.freeze({
          participantId: revision.actorParticipantId,
          joinOrder: revision.actorJoinOrder,
        }),
        reason: revision.reason,
      }),
    ),
  ]);

const detailOf = (
  {
    registration,
    viewer,
  }: Extract<GroupExpenseDetailReadResult, { kind: 'Read' }>,
  actorSubject: string,
): GroupExpenseDetail => {
  const { expense, registeredAt } = registration;
  const { canCorrect, canCancel } = expense.preSettlementOptionsFor({
    subject: actorSubject,
    isCurrentOwner: viewer.isCurrentOwner,
  });
  return Object.freeze({
    expense: groupExpenseItemOf(registration),
    version: expense.version,
    viewerCanCorrect: viewer.isGroupActive && canCorrect,
    viewerCanCancel: viewer.isGroupActive && canCancel,
    revisions: revisionsOf(expense, registeredAt),
  });
};

/**
 * 支出1件の現在の内容と履歴を返すQuery Use Case（ADR
 * `manual-expense-correction-and-cancellation` §4・§6）。見られる人は一覧と同じ。
 *
 * 精算ができるまでは、保存済みの支出をすべて精算前とみなす。精算を公開する前に、精算中の支出では
 * 訂正・取消できないと返す条件を、操作の側と合わせて足す（同ADR §9）。
 */
export class GetGroupExpenseService<BorrowedQuery> {
  /**
   * @param reader Transactionを所有する読取のPort。
   * @param membership Groupを所有するContextが応える、詳細用の在籍確認のPort。
   */
  constructor(
    private readonly reader: GroupExpenseDetailReadPort<BorrowedQuery>,
    private readonly membership: ExpenseDetailViewingMembershipPort<BorrowedQuery>,
  ) {}

  /**
   * @param query 閲覧者、支出のGroup、読む支出。
   * @returns 現在の内容、版、閲覧者ができる操作、履歴。
   * @throws GetGroupExpenseApplicationError 入力の違反（I/Oの前）、閲覧できないかGroupにない支出、
   *   障害。元の例外は原因として保持しない。
   */
  async get(query: GetGroupExpenseQuery): Promise<GroupExpenseDetail> {
    const { actorSubject, groupId, expenseId } = query;
    if (!isUuidV4(groupId) || !isUuidV4(expenseId)) {
      throw new GetGroupExpenseApplicationError('INVALID_INPUT');
    }
    try {
      const membership = await this.membership.prepare({
        groupId,
        actorSubject,
      });
      const result = await this.reader.read({ groupId, expenseId }, (lent) =>
        membership.confirm(lent),
      );
      if (result.kind === 'NotFound') {
        throw new GetGroupExpenseApplicationError('NOT_FOUND');
      }
      return detailOf(result, actorSubject);
    } catch (error) {
      throw error instanceof GetGroupExpenseApplicationError
        ? error
        : new GetGroupExpenseApplicationError('UNAVAILABLE');
    }
  }
}
