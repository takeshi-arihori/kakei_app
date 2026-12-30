import type { GroupExpense } from '../domain/group-expense.js';

/**
 * 再送の同一判定に使う、検査済みの登録内容。値は入力のままで、意味を持たない違い
 * （割合の並び順、内容の省略と`null`）だけをそろえてある。
 */
export type ExpenseRegistrationContent = Readonly<{
  /** YYYY-MM-DDの購入暦日。 */
  occurredOn: string;
  /** 円の整数額。 */
  amount: number;
  /** 正規化していない内容。内容なしは`null`。 */
  description: string | null;
  /** 実支払者のParticipant参照。 */
  payerParticipantId: string;
  /** `participantId`の昇順（UTF-16 code unit）に並べた割合。 */
  allocations: readonly Readonly<{
    /** 割合の対象のParticipant参照。 */
    participantId: string;
    /** 0〜100の10%刻みの割合。 */
    percentage: number;
  }>[];
}>;

/** 1つの登録操作。同じGroup・操作者・`operationId`の一致だけを再送とみなす。 */
export type ExpenseRegistrationOperation = Readonly<{
  /** 小文字canonicalのUUIDv4。locatorとfingerprintの用途鍵もこのGroup単位で選ぶ。 */
  groupId: string;
  /** 認証で確立した操作者。平文で保存しない。 */
  actorSubject: string;
  /** Clientが意図ごとに作るUUIDv4。平文で保存しない。 */
  operationId: string;
  /** 同じ内容の再送かを決める登録内容。平文で保存しない。 */
  content: ExpenseRegistrationContent;
}>;

/** 再送照合の結果。鍵やfingerprintの障害は結果にせず、例外にする。 */
export type ExpenseRegistrationReplay =
  | Readonly<{
      /** この操作の成功記録がない。 */
      kind: 'Missing';
    }>
  | Readonly<{
      /** 同じ内容の成功記録がある。 */
      kind: 'Replayed';
      /** 最初の登録で確定した支出ID。 */
      expenseId: string;
    }>
  | Readonly<{
      /** 同じ操作で、内容の違う成功記録がある。 */
      kind: 'Mismatch';
    }>;

/** 支出と一緒に暗号化して保存する登録事実。訂正・取消の後も、登録時刻は変えずに持つ。 */
export type ExpenseRegistration = Readonly<{
  /** 登録時の参加者・割合・負担額・登録者を固定した支出。登録では版1。 */
  expense: GroupExpense;
  /**
   * 在籍確認のLockの後に決めたUTCの登録時刻（ISO 8601、ミリ秒）。公開するのは暗号化した値だけで、
   * 同じ時刻を平文の`created_at`にも置き、並びと`after`の基準にだけ使う。
   */
  registeredAt: string;
}>;

/** Transactionの中で使える能力。確定と取消の権限は含まない。 */
export type ExpenseRegistrationScope<BorrowedQuery> = Readonly<{
  /** 在籍確認へ貸すquery能力。Transactionが終わった後は使えない。 */
  query: BorrowedQuery;
  /**
   * この操作の成功記録を照合する。呼ぶたびに読み直し、その時点までに他のTransactionが
   * commitした記録も見つける（READ COMMITTED）。
   * @returns 記録なし、同じ内容の再送、内容の違う再送のどれか。
   * @throws Error 接続・鍵の障害、または知らない鍵版。
   */
  findReplay(): Promise<ExpenseRegistrationReplay>;
}>;

/** Transactionの終わらせ方。 */
export type ExpenseRegistrationDecision<Result> =
  | Readonly<{
      /** 支出、locator、fingerprintを同じcommitで保存する。 */
      kind: 'Commit';
      /** 保存する登録事実。 */
      registration: ExpenseRegistration;
      /** commitできた場合に返す値。 */
      result: Result;
    }>
  | Readonly<{
      /** 何も保存せずに終える。 */
      kind: 'Rollback';
      /** そのまま返す値。 */
      result: Result;
    }>;

/** Transactionの結果。 */
export type ExpenseRegistrationOutcome<Result> =
  | Readonly<{
      /** 決めたとおりにcommitまたはrollbackを終えた。 */
      kind: 'Completed';
      /** 決めたときの値。 */
      result: Result;
    }>
  | Readonly<{
      /** 同じ操作の同時実行が先に確定し、locatorの一意制約で負けた。全体をrollback済み。 */
      kind: 'DuplicateOperation';
    }>;

/**
 * 支出の登録のTransactionを所有する保存のPort（ADR
 * `expense-registration-consistency-and-protection` §2〜§5）。locatorとfingerprintの計算、
 * 暗号化、SQLはAdapterが担う。判定の順序はUse Caseが決める。
 */
export interface ExpenseRegistrationStore<BorrowedQuery> {
  /**
   * 操作のdigestを用意してからTransactionを1つ開き、`decide`の決定どおりに終える。
   * 不在のGroupや、まだ鍵のないGroupは障害にせず、`findReplay`が`Missing`を返す。例外にすると、
   * 在籍確認へ進まず、Groupの有無が利用者に分かる。
   * @param operation 再送照合と保存の両方を束縛する操作。
   * @param decide Transactionの中で1回だけ呼ぶ判断。例外を投げたら全体をrollbackし、例外で終える。
   * @returns 決定どおりに終えた結果、またはlocatorの一意制約で負けたこと。
   * @throws Error 接続・鍵・暗号・保存の障害、`decide`の例外、commitの結果不明。
   *   自動で再実行しない。
   */
  transact<Result>(
    operation: ExpenseRegistrationOperation,
    decide: (
      scope: ExpenseRegistrationScope<BorrowedQuery>,
    ) => Promise<ExpenseRegistrationDecision<Result>>,
  ): Promise<ExpenseRegistrationOutcome<Result>>;
}
