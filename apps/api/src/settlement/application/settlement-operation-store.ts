import type { SettlementCase } from '../domain/settlement-case.js';

/** 申請の内容。意味を持たない違い（選んだ順）だけをそろえてある。 */
export type SettlementRequestAction = Readonly<{
  /** 新しい精算の申請。 */
  kind: 'Request';
  /** 選んだ支出と、申請者が見ていた版。`expenseId`の昇順で重複しない。 */
  expenses: readonly Readonly<{
    /** 小文字canonicalのUUIDv4。 */
    expenseId: string;
    /** 申請者が見ていた支出の版。 */
    expectedVersion: number;
  }>[];
}>;

/**
 * 1つの精算の操作。locatorはGroup・操作者・`operationId`の組だけで決める。fingerprintには`action`の
 * 全項目（種別を含む）を入れ、違う操作・対象・内容と一致させない。
 */
export type SettlementOperation = Readonly<{
  /** 小文字canonicalのUUIDv4。locatorとfingerprintの用途鍵もこのGroup単位で選ぶ。 */
  groupId: string;
  /** 認証で確立した操作者。平文で保存しない。 */
  actorSubject: string;
  /** Clientが意図ごとに作るUUIDv4。平文で保存しない。 */
  operationId: string;
  /** 操作の内容。平文で保存しない。 */
  action: SettlementRequestAction;
}>;

/** 再送照合の結果。鍵やfingerprintの障害は結果にせず、例外にする。 */
export type SettlementOperationReplay =
  | Readonly<{
      /** この操作の成功記録がない。 */
      kind: 'Missing';
    }>
  | Readonly<{
      /** 同じ内容の成功記録がある。 */
      kind: 'Replayed';
      /** 最初に成立した操作の精算のID。 */
      settlementId: string;
    }>
  | Readonly<{
      /** 同じ操作IDで、操作・対象・内容の違う成功記録がある。 */
      kind: 'Mismatch';
    }>;

/** Transactionの中で使える能力。確定と取消の権限は含まない。 */
export type SettlementOperationScope<BorrowedQuery> = Readonly<{
  /** ほかのContextへ貸すquery能力。Transactionが終わった後は使えない。 */
  query: BorrowedQuery;
  /**
   * この操作の成功記録を照合する。呼ぶたびに読み直し、その時点までに他のTransactionが
   * commitした記録も見つける（READ COMMITTED）。
   * @returns 記録なし、同じ内容の再送、違う内容の再送のどれか。
   * @throws Error 接続・鍵の障害、または知らない鍵版。
   */
  findReplay(): Promise<SettlementOperationReplay>;
}>;

/** Transactionの終わらせ方。 */
export type SettlementOperationDecision<Result> =
  | Readonly<{
      /**
       * 精算と成功記録を、同じTransactionで変えた支出と一緒にcommitする。申請では、精算と最初の
       * Revisionを新しく保存する。
       */
      kind: 'Commit';
      /** 保存する精算。 */
      settlement: SettlementCase;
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
export type SettlementOperationOutcome<Result> =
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
 * 精算の操作のTransactionを所有する保存のPort（ADR `settlement-request-and-approval` §8・§9）。
 * locatorとfingerprintの計算、暗号化、SQLはAdapterが担う。判定の順序はUse Caseが決める。
 */
export interface SettlementOperationStore<BorrowedQuery> {
  /**
   * 操作のdigestを用意してからTransactionを1つ開き、`decide`の決定どおりに終える。
   * 不在のGroupや、まだ鍵のないGroupは障害にせず、`findReplay`が`Missing`を返す。例外にすると、
   * 在籍確認へ進まず、Groupの有無が利用者に分かる。
   * @param operation 再送照合と保存の両方を束縛する操作。
   * @param decide Transactionの中で1回だけ呼ぶ判断。例外を投げたら全体をrollbackし、例外で終える。
   * @returns 決定どおりに終えた結果、またはlocatorの一意制約で負けたこと。
   * @throws Error 接続・鍵・暗号・保存の障害、`decide`の例外、commitの結果不明。自動で再実行しない。
   */
  transact<Result>(
    operation: SettlementOperation,
    decide: (
      scope: SettlementOperationScope<BorrowedQuery>,
    ) => Promise<SettlementOperationDecision<Result>>,
  ): Promise<SettlementOperationOutcome<Result>>;
}
