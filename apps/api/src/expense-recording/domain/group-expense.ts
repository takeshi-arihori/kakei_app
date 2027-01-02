import type {
  ReflectReceiptAdjustmentAmountCorrection,
  ReceiptAdjustmentAmountCorrection,
} from './receipt-adjustment-amount-correction.js';
import type {
  ReflectReceiptItemAmountCorrection,
  ReceiptItemAmountCorrection,
} from './receipt-item-amount-correction.js';
import type { ConfirmedReceiptSnapshot } from './receipt.js';
import type { ReceiptBundleEditingFacts } from './receipt-bundle-editing-facts.js';
import type {
  ReflectReceiptBundleItemMovement,
  ReceiptBundleItemMovement,
} from './receipt-bundle-item-movement.js';
import { Money } from '../../shared/domain/money.js';

import {
  ExpenseInvariantViolation,
  type ExpenseInvariantViolationCode,
} from './expense-invariant-violation.js';
import { ExpenseDescription } from './value-objects/expense-description.js';
import { ExpenseId } from './value-objects/expense-id.js';
import { isExpenseText } from './value-objects/expense-text.js';
import { OccurredOn } from './value-objects/occurred-on.js';
import type {
  CorrectExpenseAmount,
  ExpenseAmountCorrection,
} from './expense-amount-correction.js';
import {
  MAX_PRE_SETTLEMENT_CORRECTIONS,
  type CancelExpenseBeforeSettlement,
  type CorrectExpenseBeforeSettlement,
  type PreSettlementExpenseRevision,
  type PreSettlementOptions,
  type PreSettlementRevisionActor,
} from './pre-settlement-expense-revision.js';
import {
  MAX_SETTLEMENT_STARTS,
  type ExpenseSettlementEvent,
  type ExpenseSettlementState,
  type ResolveExpenseSettlement,
  type StartExpenseSettlement,
} from './expense-settlement-event.js';
import type {
  ChangeReceiptBundleSplit,
  ReceiptBundleSplitChange,
} from './receipt-bundle-split-change.js';

/** Applicationが登録判断時に取得する参加者事実。現在の認可の証拠にはしない。 */
export type ExpenseParticipantInput = {
  /** 再参加で再利用しない、登録時点のParticipant参照。 */
  readonly participantId: string;
  /** GMが付与する1以上の一意な参加順。配列順から推測しない。 */
  readonly joinOrder: number;
  /** 0〜100の10%刻み。全Participantで合計100%とする。 */
  readonly percentage: number;
};

/** 内部Domain生成用の事実。信頼Actor・Active判定・fence確認はApplicationが担う。 */
export type RegisterGroupExpenseInput = {
  /** 前段で発番した支出識別子。ここでは発番・再送判定を行わない。 */
  readonly id: string;
  /** ADR #85のcanonical Group IDを値として参照する。 */
  readonly groupId: string;
  /** 手入力登録者またはReceipt Uploader。Participant寿命と別の安定Actorで本人性は証明しない。 */
  readonly sourceOwnerSubject: string;
  /** 購入の暦日。登録Timestampと混同しない。 */
  readonly occurredOn: string;
  /** JPY整数額。非負safe integerは実装制限でありProduct上限ではない。 */
  readonly amount: number;
  /** 手入力の任意の内容。省略と`null`は内容なしで、空文字は拒否する。Receipt由来の登録では渡さない。 */
  readonly description?: string | null;
  /** 実支払者の登録時Participant参照。固定集合内に存在すること。 */
  readonly payerParticipantId: string;
  /** 登録時点の全対象Participantと配賦。後からMembershipを反映しない。 */
  readonly participants: readonly ExpenseParticipantInput[];
};

/** 登録Participant参照と、その版の割合・負担を一体として固定した値。 */
export type ExpenseAllocation = {
  /** 過去の支払責務を保持するParticipant参照。 */
  readonly participantId: string;
  /** 最大剰余の同率時に使う、登録時の参加順。 */
  readonly joinOrder: number;
  /** この版の10%刻みの割合。0%は0円のまま保持する。 */
  readonly percentage: number;
  /** 合計額と整数配賦から導出する、変更できないJPY負担。 */
  readonly burden: Money;
};

/** 精算へ渡す不変な現在事実。旧値は初回事実と変更履歴に残す。公開／保存Schemaではない。 */
export type GroupExpenseSnapshot = {
  /** 同じ支出を追跡する不変な識別子。 */
  readonly id: ExpenseId;
  /** この支出が所属するGroupのcanonical参照。 */
  readonly groupId: string;
  /** 手入力登録者またはReceipt UploaderであるSource Owner参照。 */
  readonly sourceOwnerSubject: string;
  /** 購入月の根拠となる購入暦日。 */
  readonly occurredOn: OccurredOn;
  /** この版のJPY総額。訂正はRootから新しい値として作る。 */
  readonly total: Money;
  /** 手入力の内容。内容なしは`null`。登録後は精算前の訂正だけが変える。 */
  readonly description: ExpenseDescription | null;
  /** 脱退だけでは変更しない実支払者。手入力は精算前の訂正、Bundleは初Snapshot選択前の明示変更を許す。 */
  readonly payerParticipantId: string;
  /** 登録Participant集合・参加順を維持するこの版の割合と負担。 */
  readonly allocations: readonly ExpenseAllocation[];
};

const requireReference = (value: string): void => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ExpenseInvariantViolation(
      'IDENTIFIER_EMPTY',
      'Participant and source owner references must not be empty',
    );
  }
};

const immutableMoney = (amount: number): Money =>
  Object.freeze(Money.jpy(amount));

const requirePreSettlement = (
  condition: boolean,
  code: ExpenseInvariantViolationCode,
): void => {
  if (!condition)
    throw new ExpenseInvariantViolation(
      code,
      'Pre-settlement revision invariant violated',
    );
};

const requireSettlement = (
  condition: boolean,
  code: ExpenseInvariantViolationCode,
): void => {
  if (!condition)
    throw new ExpenseInvariantViolation(
      code,
      'Expense settlement invariant violated',
    );
};

const requireBundleChange = (
  condition: boolean,
  code: ExpenseInvariantViolationCode,
): void => {
  if (!condition)
    throw new ExpenseInvariantViolation(
      code,
      'Bundle change invariant violated',
    );
};

/** 個別支出Rootとして登録facts・整数配賦・版を守る。金額訂正操作は手入力の既存契約に従う。 */
export class GroupExpense {
  private constructor(
    private readonly state: GroupExpenseSnapshot,
    /** 登録時点の全事実。金額訂正・Bundle配賦変更・Item移動後も維持する。 */
    readonly initialSnapshot: GroupExpenseSnapshot = state,
    /** 初回1、精算前の訂正・取消、精算の出来事、金額／Adjustment訂正・実配賦変更・Item移動反映ごと+1。保存CASは別責務。 */
    readonly version: number = 1,
    /** 金額だけの順序付き訂正履歴。旧値・変更者・時刻・理由を保持する。 */
    readonly corrections: readonly ExpenseAmountCorrection[] = Object.freeze(
      [],
    ),
    /** Bundleのpayer／割合変更履歴。金額訂正後も維持する。 */
    readonly bundleSplitChanges: readonly ReceiptBundleSplitChange[] = Object.freeze(
      [],
    ),
    /** Item移動の額反映履歴。同額移動も残し、他操作後も維持する。 */
    readonly bundleItemMovements: readonly ReceiptBundleItemMovement[] = Object.freeze(
      [],
    ),
    /** Receipt Item原額訂正の当Pair財務反映履歴。他種変更でも保持する。 */
    readonly receiptItemAmountCorrections: readonly ReceiptItemAmountCorrection[] = Object.freeze(
      [],
    ),
    /** Receiptの税・値引き等の額訂正反映履歴。他の訂正・配賦操作でも保持する。 */
    readonly receiptAdjustmentAmountCorrections: readonly ReceiptAdjustmentAmountCorrection[] = Object.freeze(
      [],
    ),
    /** 手入力の、精算前の訂正と取消の履歴。版の昇順で、取消があれば最後になる。 */
    readonly preSettlementRevisions: readonly PreSettlementExpenseRevision[] = Object.freeze(
      [],
    ),
    /** 精算の対象になった・外れた・終わった履歴。版の昇順で、訂正・取消と版の番号を共有する。 */
    readonly settlementEvents: readonly ExpenseSettlementEvent[] = Object.freeze(
      [],
    ),
  ) {
    Object.freeze(this);
  }

  /**
   * 訂正やCase選択で維持する支出の同一性を返す。
   * @returns このRootの変更できないExpense ID。
   */
  get id(): ExpenseId {
    return this.state.id;
  }

  /**
   * 支出の現在の状態を返す。取り消した支出は、内容を残したまま二度と変えられない。
   * @returns 取り消していれば`Cancelled`、それ以外は`Registered`。
   */
  get status(): 'Registered' | 'Cancelled' {
    return this.preSettlementRevisions.at(-1)?.kind === 'Cancelled'
      ? 'Cancelled'
      : 'Registered';
  }

  /**
   * 支出がいま精算とどう関わっているかを返す。
   * @returns 未精算、またはどの精算かを持つ精算中・精算済み。
   */
  get settlement(): ExpenseSettlementState {
    const last = this.settlementEvents.at(-1);
    return Object.freeze(
      last === undefined || last.kind === 'Released'
        ? { status: 'Unsettled' }
        : {
            status: last.kind === 'Started' ? 'InSettlement' : 'Settled',
            caseId: last.caseId,
          },
    );
  }

  /**
   * 支出を新しい精算の対象にできるかを、操作と同じ条件で返す。何も変えない。
   * @returns 版・Case ID・時刻を除く条件をすべて満たせば`true`。
   */
  get canBeSettled(): boolean {
    return this.settlementRefusal() === null;
  }

  /**
   * 未精算の支出を精算の対象にする。外れるか終わるまで、内容を変えられない。
   * @param input 在籍、精算の側の条件、手入力の支出であることの確認と、保存の競合の裁定はApplicationが担う。
   * @returns 版を1つ進め、`Started`の出来事を足した新しいRoot。元のRootは変えない。
   * @throws ExpenseInvariantViolation 版、状態・上限、Case ID・時刻の順に確かめ、最初の違反で拒否する。
   */
  startSettlement(input: StartExpenseSettlement): GroupExpense {
    this.requireSettleable(input);
    return this.appendSettlementEvent('Started', input);
  }

  /**
   * 申請と同時に精算が終わる支出を、精算済みにする。対象になった出来事は残さない。
   * @param input 前提と条件は`startSettlement`と同じ。
   * @returns 版を1つ進め、`Completed`の出来事だけを足した新しいRoot。元のRootは変えない。
   * @throws ExpenseInvariantViolation `startSettlement`と同じ。
   */
  settleAtOnce(input: StartExpenseSettlement): GroupExpense {
    this.requireSettleable(input);
    return this.appendSettlementEvent('Completed', input);
  }

  /**
   * 精算中の支出を対象から外し、ふつうの未精算へ戻す。
   * @param input 精算中はほかの操作で変わらないので、版ではなくCase IDの一致だけを確かめる。
   * @returns 版を1つ進め、`Released`の出来事を足した新しいRoot。元のRootは変えない。
   * @throws ExpenseInvariantViolation その精算の精算中でない、または時刻が不正。
   */
  releaseFromSettlement(input: ResolveExpenseSettlement): GroupExpense {
    this.requireInSettlementOf(input);
    return this.appendSettlementEvent('Released', input);
  }

  /**
   * 精算中の支出を精算済みにする。以後の変更をすべて拒否する。
   * @param input 条件は`releaseFromSettlement`と同じ。
   * @returns 版を1つ進め、`Completed`の出来事を足した新しいRoot。元のRootは変えない。
   * @throws ExpenseInvariantViolation `releaseFromSettlement`と同じ。
   */
  completeSettlement(input: ResolveExpenseSettlement): GroupExpense {
    this.requireInSettlementOf(input);
    return this.appendSettlementEvent('Completed', input);
  }

  /** 精算の対象にできない最初の理由。できれば`null`。 */
  private settlementRefusal(): ExpenseInvariantViolationCode | null {
    if (this.status === 'Cancelled') return 'EXPENSE_CANCELLED';
    const fixed = this.settlementFixCode();
    if (fixed !== null) return fixed;
    if (!this.hasNoOtherHistory()) return 'EXPENSE_NOT_SETTLEABLE';
    // 申請と同時に終わった支出は未精算へ戻らないので、対象になった回数は`Started`の数になる。
    const starts = this.settlementEvents.filter((e) => e.kind === 'Started');
    return starts.length < MAX_SETTLEMENT_STARTS
      ? null
      : 'SETTLEMENT_START_LIMIT_REACHED';
  }

  /** 精算のために内容を変えられない理由。未精算なら`null`。 */
  private settlementFixCode(): ExpenseInvariantViolationCode | null {
    switch (this.settlement.status) {
      case 'Unsettled':
        return null;
      case 'InSettlement':
        return 'EXPENSE_IN_SETTLEMENT';
      case 'Settled':
        return 'EXPENSE_SETTLED';
    }
  }

  private requireSettleable({ expectedVersion }: StartExpenseSettlement): void {
    requireSettlement(
      expectedVersion === this.version,
      'EXPENSE_VERSION_CONFLICT',
    );
    const refusal = this.settlementRefusal();
    if (refusal !== null) requireSettlement(false, refusal);
  }

  private requireInSettlementOf({ caseId }: ResolveExpenseSettlement): void {
    const { settlement } = this;
    requireSettlement(
      settlement.status === 'InSettlement' && settlement.caseId === caseId,
      'EXPENSE_NOT_IN_SETTLEMENT',
    );
  }

  private appendSettlementEvent(
    kind: ExpenseSettlementEvent['kind'],
    { caseId, at }: ResolveExpenseSettlement,
  ): GroupExpense {
    requireSettlement(
      typeof caseId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          caseId,
        ),
      'CASE_REFERENCE_INVALID',
    );
    requireSettlement(
      at instanceof Date && Number.isFinite(at.getTime()),
      'UTC_INSTANT_INVALID',
    );
    const event: ExpenseSettlementEvent = Object.freeze({
      kind,
      version: this.version + 1,
      at: at.toISOString(),
      caseId,
    });
    return new GroupExpense(
      this.state,
      this.initialSnapshot,
      this.version + 1,
      this.corrections,
      this.bundleSplitChanges,
      this.bundleItemMovements,
      this.receiptItemAmountCorrections,
      this.receiptAdjustmentAmountCorrections,
      this.preSettlementRevisions,
      Object.freeze([...this.settlementEvents, event]),
    );
  }

  /**
   * 精算前の手入力支出の全項目を直す。登録時の参加者は変えず、負担額を計算し直す。
   * @param input 在籍・手入力の支出であることの確認と、保存の競合の裁定はApplicationが担う。
   * @returns 版を1つ進め、訂正の記録を足した新しいRoot。元のRootは変えない。
   * @throws ExpenseInvariantViolation 資格、版、状態・上限、理由・時刻、内容の順に確かめ、最初の違反で拒否する。
   */
  correctBeforeSettlement(input: CorrectExpenseBeforeSettlement): GroupExpense {
    this.requirePreSettlementOperation(input);
    requirePreSettlement(
      this.isBelowCorrectionLimit(),
      'CORRECTION_LIMIT_REACHED',
    );
    this.requireRevisionRecordable(input);
    const percentages = new Map(
      input.percentages.map((p) => [p.participantId, p.percentage]),
    );
    requirePreSettlement(
      input.percentages.length === this.state.allocations.length &&
        percentages.size === this.state.allocations.length &&
        this.state.allocations.every((a) => percentages.has(a.participantId)),
      'PARTICIPANT_SET_MISMATCH',
    );
    // 値の条件と配賦を登録と一致させるため、登録の生成を再利用する。
    const after = GroupExpense.register({
      id: this.id.value,
      groupId: this.state.groupId,
      sourceOwnerSubject: this.state.sourceOwnerSubject,
      occurredOn: input.occurredOn,
      amount: input.amount,
      description: input.description,
      payerParticipantId: input.payerParticipantId,
      participants: this.state.allocations.map((a) => ({
        participantId: a.participantId,
        joinOrder: a.joinOrder,
        percentage: percentages.get(a.participantId)!,
      })),
    }).snapshot();
    requirePreSettlement(
      !after.occurredOn.equals(this.state.occurredOn) ||
        after.total.amount !== this.state.total.amount ||
        after.description?.value !== this.state.description?.value ||
        after.payerParticipantId !== this.state.payerParticipantId ||
        after.allocations.some(
          (a, n) => a.percentage !== this.state.allocations[n].percentage,
        ),
      'CORRECTION_UNCHANGED',
    );
    return this.appendPreSettlementRevision('Corrected', input, after);
  }

  /**
   * 精算前の手入力支出を取り消す。内容は残し、以後の変更をすべて拒否する。
   * @param input 前提は訂正と同じ。取消の回数の上限はない。
   * @returns 版を1つ進め、取消の記録を足した新しいRoot。元のRootは変えない。
   * @throws ExpenseInvariantViolation 資格、版、状態、理由・時刻の順に確かめ、最初の違反で拒否する。
   */
  cancelBeforeSettlement(input: CancelExpenseBeforeSettlement): GroupExpense {
    this.requirePreSettlementOperation(input);
    this.requireRevisionRecordable(input);
    return this.appendPreSettlementRevision('Cancelled', input, this.state);
  }

  /**
   * 操作者が精算前の訂正・取消をできるかを、操作と同じ条件で返す。何も変えない。
   * @param actor 本人性を確立済みの操作者と、同じ判断点で現在のOwnerか。
   * @returns できる操作。Groupの状態の確認は、Applicationが担う。
   */
  preSettlementOptionsFor(
    actor: Pick<PreSettlementRevisionActor, 'subject' | 'isCurrentOwner'>,
  ): PreSettlementOptions {
    const canCancel =
      this.isRevisableBy(actor) &&
      this.status !== 'Cancelled' &&
      this.settlementFixCode() === null &&
      this.hasNoOtherHistory();
    return Object.freeze({
      canCorrect: canCancel && this.isBelowCorrectionLimit(),
      canCancel,
    });
  }

  private isRevisableBy({
    subject,
    isCurrentOwner,
  }: Pick<PreSettlementRevisionActor, 'subject' | 'isCurrentOwner'>): boolean {
    return subject === this.state.sourceOwnerSubject || isCurrentOwner === true;
  }

  private isBelowCorrectionLimit(): boolean {
    return this.preSettlementRevisions.length < MAX_PRE_SETTLEMENT_CORRECTIONS;
  }

  /** 却下後の金額訂正とReceipt由来の変更は、ほかの操作と混ざる場合の扱いが未決なので受け付けない。 */
  private hasNoOtherHistory(): boolean {
    return [
      this.corrections,
      this.bundleSplitChanges,
      this.bundleItemMovements,
      this.receiptItemAmountCorrections,
      this.receiptAdjustmentAmountCorrections,
    ].every((history) => history.length === 0);
  }

  private requirePreSettlementOperation({
    actor,
    expectedVersion,
  }: CancelExpenseBeforeSettlement): void {
    requireReference(actor.subject);
    requirePreSettlement(
      this.isRevisableBy(actor),
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
    requirePreSettlement(
      expectedVersion === this.version,
      'EXPENSE_VERSION_CONFLICT',
    );
    requirePreSettlement(this.status !== 'Cancelled', 'EXPENSE_CANCELLED');
    const fixed = this.settlementFixCode();
    if (fixed !== null) requirePreSettlement(false, fixed);
    requirePreSettlement(this.hasNoOtherHistory(), 'EXPENSE_NOT_CORRECTABLE');
  }

  private requireRevisionRecordable({
    actor,
    reason,
    at,
  }: CancelExpenseBeforeSettlement): void {
    requireReference(actor.participantId);
    requirePreSettlement(
      Number.isSafeInteger(actor.joinOrder) && actor.joinOrder >= 1,
      'JOIN_ORDER_INVALID',
    );
    requirePreSettlement(
      reason === null || isExpenseText(reason),
      'REVISION_REASON_INVALID',
    );
    requirePreSettlement(
      at instanceof Date && Number.isFinite(at.getTime()),
      'UTC_INSTANT_INVALID',
    );
  }

  private appendPreSettlementRevision(
    kind: PreSettlementExpenseRevision['kind'],
    { actor, reason, at }: CancelExpenseBeforeSettlement,
    after: GroupExpenseSnapshot,
  ): GroupExpense {
    const record: PreSettlementExpenseRevision = Object.freeze({
      kind,
      actorSubject: actor.subject,
      actorParticipantId: actor.participantId,
      actorJoinOrder: actor.joinOrder,
      at: at.toISOString(),
      reason,
      previousVersion: this.version,
      version: this.version + 1,
      before: this.state,
      after,
    });
    return new GroupExpense(
      after,
      this.initialSnapshot,
      this.version + 1,
      this.corrections,
      this.bundleSplitChanges,
      this.bundleItemMovements,
      this.receiptItemAmountCorrections,
      this.receiptAdjustmentAmountCorrections,
      Object.freeze([...this.preSettlementRevisions, record]),
      this.settlementEvents,
    );
  }

  /** Receipt由来の操作は、手入力専用の履歴を引き継がない。落とす前に拒否する。 */
  private requireNoManualExpenseHistory(): void {
    requireBundleChange(
      this.preSettlementRevisions.length === 0 &&
        this.settlementEvents.length === 0,
      'EXPENSE_NOT_CORRECTABLE',
    );
  }

  /**
   * 明示済み状態と資格で金額のみ訂正し、同IDの固定配賦を再計算する。
   * @param input Source照会・認可・実解放・atomic commitはApplication PREとなる内部入力。
   * @returns 旧事実と履歴を保持し、現在額と版を進めた新Root。
   * @throws ExpenseInvariantViolation 版・参照・状態・資格・理由・時刻・額が無効な場合。
   */
  correctAmount(input: CorrectExpenseAmount): GroupExpense {
    const requireCorrection = (
      condition: boolean,
      code: ExpenseInvariantViolationCode,
    ): void => {
      if (!condition)
        throw new ExpenseInvariantViolation(
          code,
          'Expense correction invariant violated',
        );
    };
    requireCorrection(this.status !== 'Cancelled', 'EXPENSE_CANCELLED');
    // 却下された精算の対象も精算中のままなので、同じ精算での訂正を決めるまで受け付けない。
    requireCorrection(
      this.settlementEvents.length === 0,
      'EXPENSE_NOT_CORRECTABLE',
    );
    requireCorrection(
      Number.isSafeInteger(input.expectedExpenseVersion) &&
        input.expectedExpenseVersion === this.version,
      'EXPENSE_VERSION_CONFLICT',
    );
    const fact = input.caseFact;
    requireCorrection(
      fact.groupId === this.state.groupId && fact.expenseId === this.id.value,
      'CASE_FACT_MISMATCH',
    );
    requireCorrection(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        fact.caseId,
      ),
      'CASE_REFERENCE_INVALID',
    );
    requireCorrection(
      Number.isSafeInteger(fact.version) &&
        fact.version > 0 &&
        Number.isSafeInteger(input.expectedCaseVersion) &&
        input.expectedCaseVersion === fact.version,
      'CASE_VERSION_CONFLICT',
    );
    requireCorrection(
      fact.lifecycle === 'Rejected' ||
        ((fact.lifecycle === 'Withdrawn' || fact.lifecycle === 'Cancelled') &&
          fact.allTargetsReleased === true),
      'EXPENSE_NOT_CORRECTABLE',
    );
    requireReference(input.actorSubject);
    requireReference(input.currentOwnerSubject);
    requireCorrection(
      input.actorSubject === this.state.sourceOwnerSubject ||
        input.actorSubject === input.currentOwnerSubject,
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
    requireCorrection(
      typeof input.reason === 'string' && input.reason.trim().length > 0,
      'CORRECTION_REASON_EMPTY',
    );
    requireCorrection(
      input.correctedAt instanceof Date &&
        Number.isFinite(input.correctedAt.getTime()),
      'UTC_INSTANT_INVALID',
    );
    const calculated = GroupExpense.register({
      id: this.id.value,
      groupId: this.state.groupId,
      sourceOwnerSubject: this.state.sourceOwnerSubject,
      occurredOn: this.state.occurredOn.value,
      amount: input.amount,
      payerParticipantId: this.state.payerParticipantId,
      participants: this.state.allocations.map((a) => ({
        participantId: a.participantId,
        joinOrder: a.joinOrder,
        percentage: a.percentage,
      })),
    }).snapshot();
    const after = Object.freeze({
      ...this.state,
      total: calculated.total,
      allocations: calculated.allocations,
    });
    const record: ExpenseAmountCorrection = Object.freeze({
      actorSubject: input.actorSubject,
      correctedAt: input.correctedAt.toISOString(),
      reason: input.reason,
      previousVersion: this.version,
      version: this.version + 1,
      caseFact: Object.freeze({
        groupId: fact.groupId,
        expenseId: fact.expenseId,
        caseId: fact.caseId,
        version: fact.version,
        lifecycle: fact.lifecycle,
        allTargetsReleased: fact.allTargetsReleased,
      }),
      before: this.state,
      after,
    });
    return new GroupExpense(
      after,
      this.initialSnapshot,
      this.version + 1,
      Object.freeze([...this.corrections, record]),
      this.bundleSplitChanges,
      this.bundleItemMovements,
      this.receiptItemAmountCorrections,
      this.receiptAdjustmentAmountCorrections,
      this.preSettlementRevisions,
    );
  }

  /**
   * 未選択Bundleの編集factsに束縛し、同ID・同登録集合のpayer／割合だけを変更する。
   * @param input 実Receipt照会・本人性・同時選択の裁定はApplication PREとなる内部入力。
   * @returns 実変更の新版と不変履歴。同一財務値は全検証後に同じRootを返す。
   * @throws ExpenseInvariantViolation 版、Source facts、Actor、日時、固定集合または配賦が不正な場合。
   */
  changeBundleSplit(input: ChangeReceiptBundleSplit): GroupExpense {
    this.requireNoManualExpenseHistory();
    requireBundleChange(
      Number.isSafeInteger(input.expectedExpenseVersion) &&
        input.expectedExpenseVersion === this.version,
      'EXPENSE_VERSION_CONFLICT',
    );
    const fact = input.bundleFact;
    this.requireCurrentBundleFact(
      fact,
      input.expectedReceiptVersion,
      input.actorSubject,
    );
    requireBundleChange(
      input.changedAt instanceof Date &&
        Number.isFinite(input.changedAt.getTime()),
      'UTC_INSTANT_INVALID',
    );

    const percentages = new Map(
      input.percentages.map((p) => [p.participantId, p.percentage]),
    );
    requireBundleChange(
      input.percentages.length === this.state.allocations.length &&
        percentages.size === this.state.allocations.length &&
        this.state.allocations.every((a) => percentages.has(a.participantId)),
      'PARTICIPANT_SET_MISMATCH',
    );
    // 配列順やCaller指定joinOrderを採用せず、登録時集合へ割合だけを写して既存配賦を再利用する。
    const calculated = GroupExpense.register({
      id: this.id.value,
      groupId: this.state.groupId,
      sourceOwnerSubject: this.state.sourceOwnerSubject,
      occurredOn: this.state.occurredOn.value,
      amount: this.state.total.amount,
      payerParticipantId: input.payerParticipantId,
      participants: this.state.allocations.map((a) => ({
        participantId: a.participantId,
        joinOrder: a.joinOrder,
        percentage: percentages.get(a.participantId)!,
      })),
    }).snapshot();
    if (
      calculated.payerParticipantId === this.state.payerParticipantId &&
      calculated.allocations.every(
        (a, n) => a.percentage === this.state.allocations[n].percentage,
      )
    )
      return this;
    requireBundleChange(
      Number.isSafeInteger(this.version + 1),
      'VERSION_OVERFLOW',
    );
    const after = Object.freeze({
      ...this.state,
      payerParticipantId: calculated.payerParticipantId,
      allocations: calculated.allocations,
    });
    const record: ReceiptBundleSplitChange = Object.freeze({
      actorSubject: input.actorSubject,
      at: input.changedAt.toISOString(),
      previousVersion: this.version,
      version: this.version + 1,
      bundleFact: this.copyBundleFact(fact),
      before: this.state,
      after,
    });
    return new GroupExpense(
      after,
      this.initialSnapshot,
      this.version + 1,
      this.corrections,
      Object.freeze([...this.bundleSplitChanges, record]),
      this.bundleItemMovements,
      this.receiptItemAmountCorrections,
      this.receiptAdjustmentAmountCorrections,
    );
  }

  /**
   * 同Item移動のReceipt前後factsに束縛し、現在payer／割合で新額を再配賦する。
   * @param input 実移動Sourceの前後束縛・本人性・3Root共通commitはCaller PREとなる内部入力。
   * @returns 同ID・登録集合・payer／割合を維持する新版と履歴。同額移動でも履歴を進める。
   * @throws ExpenseInvariantViolation 版、前後Pair参照・額、Actor、時刻または新版上限が不正な場合。
   */
  reflectBundleItemMovement(
    input: ReflectReceiptBundleItemMovement,
  ): GroupExpense {
    this.requireNoManualExpenseHistory();
    requireBundleChange(
      Number.isSafeInteger(input.expectedExpenseVersion) &&
        input.expectedExpenseVersion === this.version,
      'EXPENSE_VERSION_CONFLICT',
    );
    const beforeFact = input.beforeBundleFact,
      afterFact = input.afterBundleFact;
    this.requireCurrentBundleFact(
      beforeFact,
      input.expectedReceiptVersion,
      input.actorSubject,
    );
    this.requireBundleFactShape(afterFact);
    requireBundleChange(
      Number.isSafeInteger(afterFact.receiptVersion) &&
        afterFact.receiptVersion === beforeFact.receiptVersion + 1,
      'RECEIPT_VERSION_CONFLICT',
    );
    requireBundleChange(
      afterFact.receiptId === beforeFact.receiptId &&
        afterFact.bundleId === beforeFact.bundleId &&
        afterFact.expenseId === beforeFact.expenseId &&
        afterFact.groupId === beforeFact.groupId &&
        afterFact.uploaderSubject === beforeFact.uploaderSubject &&
        afterFact.occurredOn === beforeFact.occurredOn,
      'BUNDLE_FACT_MISMATCH',
    );
    requireBundleChange(
      input.changedAt instanceof Date &&
        Number.isFinite(input.changedAt.getTime()),
      'UTC_INSTANT_INVALID',
    );
    requireBundleChange(
      Number.isSafeInteger(this.version + 1),
      'VERSION_OVERFLOW',
    );
    const calculated = GroupExpense.register({
      id: this.id.value,
      groupId: this.state.groupId,
      sourceOwnerSubject: this.state.sourceOwnerSubject,
      occurredOn: this.state.occurredOn.value,
      amount: afterFact.adjustedAmount,
      payerParticipantId: this.state.payerParticipantId,
      participants: this.state.allocations.map((a) => ({
        participantId: a.participantId,
        joinOrder: a.joinOrder,
        percentage: a.percentage,
      })),
    }).snapshot();
    const after = Object.freeze({
      ...this.state,
      total: calculated.total,
      allocations: calculated.allocations,
    });
    const record: ReceiptBundleItemMovement = Object.freeze({
      actorSubject: input.actorSubject,
      at: input.changedAt.toISOString(),
      previousVersion: this.version,
      version: this.version + 1,
      beforeBundleFact: this.copyBundleFact(beforeFact),
      afterBundleFact: this.copyBundleFact(afterFact),
      before: this.state,
      after,
    });
    return new GroupExpense(
      after,
      this.initialSnapshot,
      this.version + 1,
      this.corrections,
      this.bundleSplitChanges,
      Object.freeze([...this.bundleItemMovements, record]),
      this.receiptItemAmountCorrections,
      this.receiptAdjustmentAmountCorrections,
    );
  }

  /**
   * 実Receipt原額訂正の前後Pairへ束縛し、現在payer／割合で額と負担を再計算する。
   * @param input 実Source前後・本人性・全影響Root共通commitはCaller PREとなる内部反映入力。
   * @returns 同ID・登録集合・全既存履歴を保つExpense新版。同額Pairにも明細訂正履歴を追加する。
   * @throws ExpenseInvariantViolation 版、前後Pair・旧額・Actor・Case・理由・時刻・新版上限が不正な場合。
   */
  reflectReceiptItemAmountCorrection(
    input: ReflectReceiptItemAmountCorrection,
  ): GroupExpense {
    requireBundleChange(
      input.change?.action === 'ItemAmountCorrected',
      'BUNDLE_FACT_INVALID',
    );
    return this.reflectReceiptFinancialCorrection(input);
  }

  /**
   * 既存Adjustment訂正の前後Pairへ束縛し、額と負担を同じExpense IDへ反映する。
   * @param input 実Receipt訂正履歴と両Root期待版。本人性・Source現在版・共通commitはCaller PRE。
   * @returns 現在payer／割合・登録集合・全履歴を保持する新版。同額影響Pairにも履歴を追加する。
   * @throws ExpenseInvariantViolation 版・Pair・旧額・Adjustment・Actor・理由・UTC・Case・新版上限が不正な場合。
   */
  reflectReceiptAdjustmentAmountCorrection(
    input: ReflectReceiptAdjustmentAmountCorrection,
  ): GroupExpense {
    requireBundleChange(
      input.change?.action === 'AdjustmentAmountCorrected',
      'BUNDLE_FACT_INVALID',
    );
    return this.reflectReceiptFinancialCorrection(input);
  }

  private reflectReceiptFinancialCorrection(
    input:
      | ReflectReceiptItemAmountCorrection
      | ReflectReceiptAdjustmentAmountCorrection,
  ): GroupExpense {
    this.requireNoManualExpenseHistory();
    requireBundleChange(
      Number.isSafeInteger(input.expectedExpenseVersion) &&
        input.expectedExpenseVersion === this.version,
      'EXPENSE_VERSION_CONFLICT',
    );
    const c = input.change;
    requireBundleChange(
      c !== null &&
        typeof c === 'object' &&
        (c.action === 'ItemAmountCorrected' ||
          c.action === 'AdjustmentAmountCorrected') &&
        c.before?.status === 'Confirmed' &&
        c.after?.status === 'Confirmed',
      'BUNDLE_FACT_INVALID',
    );
    requireBundleChange(
      Number.isSafeInteger(c.previousVersion) &&
        c.previousVersion > 0 &&
        input.expectedReceiptVersion === c.previousVersion &&
        Number.isSafeInteger(c.version) &&
        c.version === c.previousVersion + 1,
      'RECEIPT_VERSION_CONFLICT',
    );
    const beforePair = c.before.bundles.find(
        (b) => b.expenseId.value === this.id.value,
      ),
      afterPair = c.after.bundles.find(
        (b) => b.expenseId.value === this.id.value,
      );
    if (!beforePair || !afterPair) return this.rejectItemAmountFact();
    requireBundleChange(
      c.before.id.equals(c.after.id) &&
        c.before.uploaderSubject === this.state.sourceOwnerSubject &&
        c.after.uploaderSubject === this.state.sourceOwnerSubject &&
        c.groupId === this.state.groupId &&
        beforePair.groupId === c.groupId &&
        afterPair.groupId === c.groupId &&
        beforePair.id.equals(afterPair.id) &&
        beforePair.itemIds.length === afterPair.itemIds.length &&
        beforePair.itemIds.every((id, n) => id === afterPair.itemIds[n]) &&
        c.before.occurredOn.value === this.state.occurredOn.value &&
        c.after.occurredOn.value === this.state.occurredOn.value,
      'BUNDLE_FACT_MISMATCH',
    );
    const beforeAmount = this.receiptPairAmount(c.before, beforePair.itemIds),
      afterAmount = this.receiptPairAmount(c.after, afterPair.itemIds);
    requireBundleChange(
      beforeAmount === this.state.total.amount,
      'BUNDLE_FACT_MISMATCH',
    );
    requireReference(c.actorSubject);
    requireReference(c.currentOwnerSubject);
    requireBundleChange(
      c.actorSubject === this.state.sourceOwnerSubject ||
        c.actorSubject === c.currentOwnerSubject,
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
    requireBundleChange(
      typeof c.reason === 'string' && c.reason.trim().length > 0,
      'CORRECTION_REASON_EMPTY',
    );
    const time = typeof c.at === 'string' ? new Date(c.at) : new Date(NaN);
    requireBundleChange(
      Number.isFinite(time.getTime()) && time.toISOString() === c.at,
      'UTC_INSTANT_INVALID',
    );
    if (c.action === 'ItemAmountCorrected') {
      const oldItem = c.before.items.find((i) => i.id === c.itemId),
        newItem = c.after.items.find((i) => i.id === c.itemId);
      requireBundleChange(
        oldItem !== undefined &&
          newItem !== undefined &&
          oldItem.originalAmount !== newItem.originalAmount,
        'BUNDLE_FACT_MISMATCH',
      );
    } else {
      requireBundleChange(
        Number.isSafeInteger(c.adjustmentIndex) &&
          c.adjustmentIndex >= 0 &&
          c.adjustmentIndex < c.before.adjustments.length &&
          c.before.adjustments.length === c.after.adjustments.length,
        'BUNDLE_FACT_MISMATCH',
      );
      requireBundleChange(
        c.before.adjustments.every((old, n) => {
          const current = c.after.adjustments[n];
          return (
            old.kind === current.kind &&
            old.target.scope === current.target.scope &&
            (old.target.scope !== 'Item' ||
              (current.target.scope === 'Item' &&
                old.target.itemId === current.target.itemId)) &&
            (n === c.adjustmentIndex
              ? old.amount !== current.amount
              : old.amount === current.amount)
          );
        }) &&
          c.before.items.length === c.after.items.length &&
          c.before.items.every((old, n) => {
            const current = c.after.items[n];
            return (
              old.id === current.id &&
              old.originalAmount === current.originalAmount &&
              old.name === current.name &&
              old.categoryId.equals(current.categoryId)
            );
          }),
        'BUNDLE_FACT_MISMATCH',
      );
    }
    const entries = c.affectedCaseFacts.filter(
      (f) => f.bundleId === beforePair.id.value,
    );
    requireBundleChange(entries.length === 1, 'BUNDLE_FACT_MISMATCH');
    const entry = entries[0],
      fact = entry.caseFact;
    const selected = c.before.bundleSnapshotSelections.some((s) =>
      s.bundleId.equals(beforePair.id),
    );
    if (selected) {
      requireBundleChange(
        fact !== null &&
          typeof fact === 'object' &&
          fact.expenseId === this.id.value &&
          fact.groupId === this.state.groupId,
        'CASE_FACT_MISMATCH',
      );
      if (!fact) return this.rejectItemAmountFact();
      requireBundleChange(
        typeof fact.caseId === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
            fact.caseId,
          ),
        'CASE_REFERENCE_INVALID',
      );
      requireBundleChange(
        Number.isSafeInteger(fact.version) &&
          fact.version > 0 &&
          entry.expectedCaseVersion === fact.version,
        'CASE_VERSION_CONFLICT',
      );
      requireBundleChange(
        fact.lifecycle === 'Rejected',
        'EXPENSE_NOT_CORRECTABLE',
      );
    } else
      requireBundleChange(
        fact === null && entry.expectedCaseVersion === null,
        'CASE_FACT_MISMATCH',
      );
    requireBundleChange(
      Number.isSafeInteger(this.version + 1),
      'VERSION_OVERFLOW',
    );
    const calculated = GroupExpense.register({
      id: this.id.value,
      groupId: this.state.groupId,
      sourceOwnerSubject: this.state.sourceOwnerSubject,
      occurredOn: this.state.occurredOn.value,
      amount: afterAmount,
      payerParticipantId: this.state.payerParticipantId,
      participants: this.state.allocations.map((a) => ({
        participantId: a.participantId,
        joinOrder: a.joinOrder,
        percentage: a.percentage,
      })),
    }).snapshot();
    const after = Object.freeze({
      ...this.state,
      total: calculated.total,
      allocations: calculated.allocations,
    });
    const common = {
      actorSubject: c.actorSubject,
      at: c.at,
      reason: c.reason,
      receiptId: c.before.id.value,
      bundleId: beforePair.id.value,
      previousReceiptVersion: c.previousVersion,
      receiptVersion: c.version,
      previousVersion: this.version,
      version: this.version + 1,
      caseFact:
        fact === null
          ? null
          : Object.freeze({
              caseId: fact.caseId,
              groupId: fact.groupId,
              expenseId: fact.expenseId,
              version: fact.version,
              lifecycle: fact.lifecycle,
            }),
      before: this.state,
      after,
    };
    if (c.action === 'AdjustmentAmountCorrected') {
      const record: ReceiptAdjustmentAmountCorrection = Object.freeze({
        ...common,
        adjustmentIndex: c.adjustmentIndex,
      });
      return new GroupExpense(
        after,
        this.initialSnapshot,
        this.version + 1,
        this.corrections,
        this.bundleSplitChanges,
        this.bundleItemMovements,
        this.receiptItemAmountCorrections,
        Object.freeze([...this.receiptAdjustmentAmountCorrections, record]),
      );
    }
    const record: ReceiptItemAmountCorrection = Object.freeze({
      ...common,
      itemId: c.itemId,
    });
    return new GroupExpense(
      after,
      this.initialSnapshot,
      this.version + 1,
      this.corrections,
      this.bundleSplitChanges,
      this.bundleItemMovements,
      Object.freeze([...this.receiptItemAmountCorrections, record]),
      this.receiptAdjustmentAmountCorrections,
    );
  }

  private rejectItemAmountFact(): never {
    throw new ExpenseInvariantViolation(
      'BUNDLE_FACT_MISMATCH',
      'Receipt financial correction fact is invalid',
    );
  }

  private receiptPairAmount(
    snapshot: ConfirmedReceiptSnapshot,
    itemIds: readonly string[],
  ): number {
    const items = itemIds.map((id) => snapshot.items.find((i) => i.id === id));
    requireBundleChange(
      items.every(
        (i) =>
          i !== undefined &&
          Number.isSafeInteger(i.adjustedAmount) &&
          i.adjustedAmount >= 0,
      ),
      'BUNDLE_FACT_INVALID',
    );
    const amount = items.reduce((n, i) => n + BigInt(i!.adjustedAmount), 0n);
    requireBundleChange(
      amount <= BigInt(Number.MAX_SAFE_INTEGER),
      'AMOUNT_INVALID',
    );
    return Number(amount);
  }

  private requireBundleFactShape(fact: ReceiptBundleEditingFacts): void {
    requireBundleChange(
      typeof fact === 'object' &&
        fact !== null &&
        [
          fact.receiptId,
          fact.bundleId,
          fact.expenseId,
          fact.groupId,
          fact.uploaderSubject,
        ].every(
          (value) => typeof value === 'string' && value.trim().length > 0,
        ) &&
        Number.isSafeInteger(fact.adjustedAmount) &&
        fact.adjustedAmount >= 0,
      'BUNDLE_FACT_INVALID',
    );
  }

  private requireCurrentBundleFact(
    fact: ReceiptBundleEditingFacts,
    expectedReceiptVersion: number,
    actorSubject: string,
  ): void {
    this.requireBundleFactShape(fact);
    requireBundleChange(
      Number.isSafeInteger(fact.receiptVersion) &&
        fact.receiptVersion > 0 &&
        Number.isSafeInteger(expectedReceiptVersion) &&
        expectedReceiptVersion === fact.receiptVersion,
      'RECEIPT_VERSION_CONFLICT',
    );
    requireBundleChange(
      fact.expenseId === this.id.value &&
        fact.groupId === this.state.groupId &&
        fact.uploaderSubject === this.state.sourceOwnerSubject &&
        fact.occurredOn === this.state.occurredOn.value &&
        fact.adjustedAmount === this.state.total.amount,
      'BUNDLE_FACT_MISMATCH',
    );
    requireReference(actorSubject);
    requireBundleChange(
      actorSubject === fact.uploaderSubject,
      'ACTOR_NOT_UPLOADER',
    );
  }

  private copyBundleFact(
    fact: ReceiptBundleEditingFacts,
  ): ReceiptBundleEditingFacts {
    return Object.freeze({
      receiptId: fact.receiptId,
      bundleId: fact.bundleId,
      expenseId: fact.expenseId,
      groupId: fact.groupId,
      receiptVersion: fact.receiptVersion,
      uploaderSubject: fact.uploaderSubject,
      occurredOn: fact.occurredOn,
      adjustedAmount: fact.adjustedAmount,
    });
  }

  /**
   * 入力を検証・copyして登録事実を固定する。認可・予約・commitは行わない。
   * @param input Applicationから渡す登録時の事実。
   * @returns 割合の合計と負担額の合計を保証する不変な支出Root。
   * @throws ExpenseInvariantViolation 識別子、暦日、金額、内容、参加者、配賦が無効の場合。
   */
  static register(input: RegisterGroupExpenseInput): GroupExpense {
    const id = ExpenseId.from(input.id);
    // ADR #85の公開ID値だけを参照し、GMのEntityやDomain型へ依存しない。
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        input.groupId,
      )
    ) {
      throw new ExpenseInvariantViolation(
        'GROUP_ID_INVALID',
        'Group reference must be a lowercase canonical UUID',
      );
    }
    requireReference(input.sourceOwnerSubject);
    requireReference(input.payerParticipantId);
    const occurredOn = OccurredOn.from(input.occurredOn);
    if (!Number.isSafeInteger(input.amount) || input.amount < 0) {
      throw new ExpenseInvariantViolation(
        'AMOUNT_INVALID',
        'JPY amount must be a non-negative safe integer',
      );
    }
    const description =
      input.description === undefined || input.description === null
        ? null
        : ExpenseDescription.from(input.description);
    if (input.participants.length < 1 || input.participants.length > 4) {
      throw new ExpenseInvariantViolation(
        'PARTICIPANT_COUNT_INVALID',
        'Expense must contain one to four participants',
      );
    }

    const participantIds = new Set<string>();
    const joinOrders = new Set<number>();
    let percentageTotal = 0;
    for (const participant of input.participants) {
      requireReference(participant.participantId);
      if (participantIds.has(participant.participantId)) {
        throw new ExpenseInvariantViolation(
          'PARTICIPANT_DUPLICATED',
          'Expense participants must be unique',
        );
      }
      participantIds.add(participant.participantId);
      if (
        !Number.isSafeInteger(participant.joinOrder) ||
        participant.joinOrder < 1
      ) {
        throw new ExpenseInvariantViolation(
          'JOIN_ORDER_INVALID',
          'Join order must be a positive safe integer',
        );
      }
      if (joinOrders.has(participant.joinOrder)) {
        throw new ExpenseInvariantViolation(
          'JOIN_ORDER_DUPLICATED',
          'Expense join orders must be unique',
        );
      }
      joinOrders.add(participant.joinOrder);
      if (
        !Number.isInteger(participant.percentage) ||
        participant.percentage < 0 ||
        participant.percentage > 100 ||
        participant.percentage % 10 !== 0
      ) {
        throw new ExpenseInvariantViolation(
          'PERCENTAGE_INVALID',
          'Split percentages must be zero to one hundred in steps of ten',
        );
      }
      percentageTotal += participant.percentage;
    }
    if (percentageTotal !== 100) {
      throw new ExpenseInvariantViolation(
        'PERCENTAGE_TOTAL_INVALID',
        'Split percentages must total one hundred',
      );
    }
    if (!participantIds.has(input.payerParticipantId)) {
      throw new ExpenseInvariantViolation(
        'PAYER_NOT_PARTICIPANT',
        'Payer must be an expense participant',
      );
    }

    // safe integerでも割合との積は範囲外になり得るため、積から端数まで整数演算する。
    const total = BigInt(input.amount);
    const shares = input.participants.map((participant) => {
      const product = total * BigInt(participant.percentage);
      return {
        participantId: participant.participantId,
        joinOrder: participant.joinOrder,
        percentage: participant.percentage,
        burden: product / 100n,
        remainder: product % 100n,
      };
    });
    const remaining = Number(
      total - shares.reduce((sum, share) => sum + share.burden, 0n),
    );
    shares.sort((left, right) => {
      const remainderOrder = Number(right.remainder - left.remainder);
      if (remainderOrder !== 0) return remainderOrder;
      const payerOrder =
        Number(right.participantId === input.payerParticipantId) -
        Number(left.participantId === input.payerParticipantId);
      return payerOrder || left.joinOrder - right.joinOrder;
    });
    // 最大剰余では追加は各人1円まで。残りがあるとき0%は配布先にならない。
    for (const share of shares.slice(0, remaining)) share.burden += 1n;
    const allocations = shares
      .sort((left, right) => left.joinOrder - right.joinOrder)
      .map((share): ExpenseAllocation =>
        Object.freeze({
          participantId: share.participantId,
          joinOrder: share.joinOrder,
          percentage: share.percentage,
          burden: immutableMoney(Number(share.burden)),
        }),
      );

    return new GroupExpense(
      Object.freeze({
        id,
        groupId: input.groupId,
        sourceOwnerSubject: input.sourceOwnerSubject,
        occurredOn,
        total: immutableMoney(input.amount),
        description,
        payerParticipantId: input.payerParticipantId,
        allocations: Object.freeze(allocations),
      }),
    );
  }

  /**
   * 後続計算用の現在事実を返す。金額・配列・各値も変更できない。
   * @returns 登録の固定factsとこの版の額・負担。旧値は訂正履歴に保持する。
   */
  snapshot(): GroupExpenseSnapshot {
    return this.state;
  }
}
