import type {
  ExpenseRegistration,
  ExpenseRegistrationContent,
  ExpenseRegistrationOutcome,
  ExpenseRegistrationReplay,
} from './expense-registration-store.js';

/** 支出への変更の内容。再送が同じ内容かを決める値で、平文で保存しない。 */
export type ExpenseChange = Readonly<{
  /** 操作者が見ていた支出の版。 */
  expectedVersion: number;
  /** 正規化していない理由。理由なしは`null`。 */
  reason: string | null;
}> &
  (
    | Readonly<{
        /** 全項目を置き換える訂正。 */
        kind: 'Correct';
        /** 変えない項目も含む、訂正後の全項目。形は登録と同じ。 */
        content: ExpenseRegistrationContent;
      }>
    | Readonly<{
        /** 内容を残す取消。 */
        kind: 'Cancel';
      }>
  );

/**
 * 1つの変更操作。locatorは登録と同じ組（Group・操作者・`operationId`）で決まり、登録で使った
 * `operationId`とも衝突する。fingerprintには`expenseId`と`change`の全項目（種別を含む）を入れ、
 * 登録や別の支出への操作と一致させない。
 */
export type ExpenseChangeOperation = Readonly<{
  /** 小文字canonicalのUUIDv4。locatorとfingerprintの用途鍵もこのGroup単位で選ぶ。 */
  groupId: string;
  /** 認証で確立した操作者。平文で保存しない。 */
  actorSubject: string;
  /** Clientが意図ごとに作るUUIDv4。平文で保存しない。 */
  operationId: string;
  /** 変更する支出。小文字canonicalのUUIDv4。 */
  expenseId: string;
  /** 変更の内容。 */
  change: ExpenseChange;
}>;

/** 行を固定した、復号前の支出。 */
export interface LockedExpense {
  /**
   * 固定した行を復号する。再送を照合し終えてから1回だけ呼ぶ。
   * @returns 現在の支出と、最初の登録時刻。操作の`groupId`と`expenseId`に一致する、手入力の
   *   登録に由来する支出だけを返す。Receipt由来の支出は返さない。
   * @throws Error 鍵の障害、復号・検証できない保存値、手入力に由来しない支出。
   */
  restore(): Promise<ExpenseRegistration>;
}

/** Transactionの中で使える能力。確定と取消の権限は含まない。 */
export type ExpenseChangeScope<BorrowedQuery> = Readonly<{
  /** 在籍確認へ貸すquery能力。Transactionが終わった後は使えない。 */
  query: BorrowedQuery;
  /**
   * この操作の成功記録を照合する。呼ぶたびに読み直し、その時点までに他のTransactionが
   * commitした記録も見つける（READ COMMITTED）。
   * @returns 記録なし、同じ内容の再送、内容・種別・支出の違う再送のどれか。登録の成功記録は
   *   常に`Mismatch`になる。
   * @throws Error 接続・鍵の障害、または知らない鍵版。
   */
  findReplay(): Promise<ExpenseRegistrationReplay>;
  /**
   * 操作のGroupと支出の両方に一致する行を`FOR UPDATE`で固定し、最新の版を読む。在籍確認で
   * Groupの行を固定した後に1回だけ呼ぶ（Lock順は常に「Group行 → 支出の行」）。
   * @returns 固定した支出。そのGroupになければ`null`で、別のGroupの支出かは区別しない。
   * @throws Error 接続の障害、Lock timeout。
   */
  lockExpense(): Promise<LockedExpense | null>;
}>;

/** Transactionの終わらせ方。 */
export type ExpenseChangeDecision<Result> =
  | Readonly<{
      /** 固定した行の更新と、locator・fingerprintの記録を同じcommitで保存する。 */
      kind: 'Commit';
      /** 版を1つ進めた支出と、変えていない登録時刻。 */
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

/**
 * 支出の変更のTransactionを所有する保存のPort（ADR
 * `manual-expense-correction-and-cancellation` §5・§7）。locatorとfingerprintの計算、暗号化、
 * SQLはAdapterが担う。判定の順序はUse Caseが決める。
 */
export interface ExpenseChangeStore<BorrowedQuery> {
  /**
   * 操作のdigestを用意してからTransactionを1つ開き、`decide`の決定どおりに終える。
   * 不在のGroupや、まだ鍵のないGroupは障害にせず、`findReplay`が`Missing`を返す。例外にすると、
   * 在籍確認へ進まず、Groupの有無が利用者に分かる。
   * @param operation 再送照合と保存の両方を束縛する操作。
   * @param decide Transactionの中で1回だけ呼ぶ判断。例外を投げたら全体をrollbackし、例外で終える。
   * @returns 決定どおりに終えた結果、またはlocatorの一意制約で負けたこと。
   * @throws Error 接続・鍵・暗号・保存の障害、`decide`の例外、commitの結果不明。行の更新は直前の
   *   版を条件にし、行を固定しているのに一致しなければ、競合ではなく障害とする。自動で再実行しない。
   */
  transact<Result>(
    operation: ExpenseChangeOperation,
    decide: (
      scope: ExpenseChangeScope<BorrowedQuery>,
    ) => Promise<ExpenseChangeDecision<Result>>,
  ): Promise<ExpenseRegistrationOutcome<Result>>;
}
