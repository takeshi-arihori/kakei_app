import type { ExpenseAllocation } from '../../domain/group-expense.js';
import type { ExpenseRegistration } from '../expense-registration-store.js';
import type { ExpenseViewingMembershipPort } from '../expense-viewing-membership-port.js';
import type {
  GroupExpenseListReadPort,
  GroupExpenseListReadResult,
} from '../group-expense-list-read-port.js';

/** 1回に返す最大件数（ADR `manual-expense-public-contract` §4）。 */
const PAGE_SIZE = 20;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Groupの支出一覧のQuery。閲覧者以外はClientの入力で、Use Caseが検査する。 */
export type ListGroupExpensesQuery = Readonly<{
  /** 認証で確立した閲覧者。Clientの申告から作らない。 */
  actorSubject: string;
  /** 読むGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** 前のページの最後の支出ID。省略と`null`は先頭から読む。 */
  after?: string | null;
}>;

/** 支出に保存した、登録時の参加者。現在の在籍は表さない。 */
export type GroupExpenseParticipant = Readonly<{
  /** 再参加で再利用しないParticipant参照。 */
  participantId: string;
  /** 登録時の参加順。「参加者N」の番号になる。 */
  joinOrder: number;
}>;

/** 参加者1人の割合と負担額。 */
export type GroupExpenseAllocation = Readonly<{
  /** 割合の対象の、登録時の参加者。 */
  participant: GroupExpenseParticipant;
  /** 0〜100の10%刻みの割合。 */
  percentage: number;
  /** 円の整数の負担額。 */
  burden: number;
}>;

/** 一覧の1件。登録者は公開契約にないので含めない。 */
export type GroupExpenseListItem = Readonly<{
  /** 支出ID。続きを読むときの`after`に使う。 */
  expenseId: string;
  /** YYYY-MM-DDの購入暦日。 */
  occurredOn: string;
  /** 暗号化して保存した、UTCの登録時刻（ISO 8601、ミリ秒）。 */
  registeredAt: string;
  /** 円の整数額。 */
  amount: number;
  /** 登録時の内容。内容なしは`null`。 */
  description: string | null;
  /** 実支払者の、登録時の参加者。 */
  payer: GroupExpenseParticipant;
  /** 登録時の参加者全員の割合と負担額。参加順。 */
  allocations: readonly GroupExpenseAllocation[];
}>;

/** 一覧の1ページ。 */
export type GroupExpenseList = Readonly<{
  /** 登録の新しい順（同時刻は支出IDの昇順）に最大20件。 */
  items: readonly GroupExpenseListItem[];
  /** 続きがあるか。 */
  hasMore: boolean;
}>;

/**
 * 一覧の失敗の種類（ADR `manual-expense-public-contract` §5）。
 *
 * - `INVALID_INPUT`: `groupId`・`after`の形式の違反、または`after`がそのGroupの支出でない
 * - `NOT_FOUND`: 閲覧できないGroup（不在・非在籍・退出済みを区別しない）
 * - `UNAVAILABLE`: 障害、または読めない支出がある
 */
export type ListGroupExpensesApplicationErrorCode =
  'INVALID_INPUT' | 'NOT_FOUND' | 'UNAVAILABLE';

const messages: Readonly<
  Record<ListGroupExpensesApplicationErrorCode, string>
> = {
  INVALID_INPUT: 'The expense list input is invalid',
  NOT_FOUND: 'The group was not found',
  UNAVAILABLE: 'The expense list is unavailable',
};

/** 一覧の失敗。messageは固定で、入力値・識別子・元の例外を含めない。 */
export class ListGroupExpensesApplicationError extends Error {
  /**
   * @param code 失敗の種類。messageもこの値だけで決まる。
   */
  constructor(readonly code: ListGroupExpensesApplicationErrorCode) {
    super(messages[code]);
    this.name = 'ListGroupExpensesApplicationError';
  }
}

const isUuidV4 = (value: unknown): boolean =>
  typeof value === 'string' && UUID_V4.test(value);

const participantOf = ({
  participantId,
  joinOrder,
}: ExpenseAllocation): GroupExpenseParticipant =>
  Object.freeze({ participantId, joinOrder });

const itemOf = ({
  expense,
  registeredAt,
}: ExpenseRegistration): GroupExpenseListItem => {
  const snapshot = expense.snapshot();
  const payer = snapshot.allocations.find(
    ({ participantId }) => participantId === snapshot.payerParticipantId,
  );
  if (payer === undefined) {
    throw new Error('The payer must be one of the registered participants');
  }
  return Object.freeze({
    expenseId: snapshot.id.value,
    occurredOn: snapshot.occurredOn.value,
    registeredAt,
    amount: snapshot.total.amount,
    description: snapshot.description?.value ?? null,
    payer: participantOf(payer),
    allocations: Object.freeze(
      [...snapshot.allocations]
        .sort((left, right) => left.joinOrder - right.joinOrder)
        .map((allocation) =>
          Object.freeze({
            participant: participantOf(allocation),
            percentage: allocation.percentage,
            burden: allocation.burden.amount,
          }),
        ),
    ),
  });
};

const listOf = (result: GroupExpenseListReadResult): GroupExpenseList => {
  switch (result.kind) {
    case 'NotViewable':
      throw new ListGroupExpensesApplicationError('NOT_FOUND');
    case 'AfterNotFound':
      throw new ListGroupExpensesApplicationError('INVALID_INPUT');
    case 'Read':
      return Object.freeze({
        items: Object.freeze(result.registrations.map(itemOf)),
        hasMore: result.hasMore,
      });
  }
};

/**
 * Groupの支出を、登録の新しい順に20件ずつ返すQuery Use Case（ADR
 * `manual-expense-public-contract` §4・§5）。見られる人はGroup概要と同じで、参加前の支出も含む。
 *
 * 閲覧の可否は、支出と`after`を調べる前に確かめる。閲覧できない人に、Groupの有無も`after`の
 * 支出の有無も区別させないためである。
 */
export class ListGroupExpensesService<BorrowedQuery> {
  /**
   * @param reader Transactionを所有する読取のPort。
   * @param membership Groupを所有するContextが応える、参照用の在籍確認のPort。
   */
  constructor(
    private readonly reader: GroupExpenseListReadPort<BorrowedQuery>,
    private readonly membership: ExpenseViewingMembershipPort<BorrowedQuery>,
  ) {}

  /**
   * @param query 閲覧者、読むGroup、続きを読む位置。
   * @returns 最大20件の支出と、続きの有無。
   * @throws ListGroupExpensesApplicationError 入力の違反（形式はI/Oの前）、閲覧できない、障害、
   *   または読めない支出がある。元の例外は原因として保持しない。
   */
  async list(query: ListGroupExpensesQuery): Promise<GroupExpenseList> {
    const { actorSubject, groupId, after = null } = query;
    if (!isUuidV4(groupId) || (after !== null && !isUuidV4(after))) {
      throw new ListGroupExpensesApplicationError('INVALID_INPUT');
    }
    try {
      const membership = await this.membership.prepare({
        groupId,
        actorSubject,
      });
      return listOf(
        await this.reader.read({ groupId, after, limit: PAGE_SIZE }, (lent) =>
          membership.confirm(lent),
        ),
      );
    } catch (error) {
      throw error instanceof ListGroupExpensesApplicationError
        ? error
        : new ListGroupExpensesApplicationError('UNAVAILABLE');
    }
  }
}
