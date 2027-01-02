import {
  judgeSettlementOperation,
  judgeSettlementViewing,
  type SettlementOperationMembershipResult,
  type SettlementViewingMembershipResult,
} from '../../application/settlement-membership.js';
import {
  prepareMembershipConfirmation,
  type MembershipConfirmationDependencies,
  type MembershipConfirmationInput,
  type MembershipIntegritySignal,
  type PreparedMembershipConfirmation,
} from './membership-confirmation.js';

const DENIED_INDEX_HIT = 'SettlementMembershipDeniedIndexHit';

/** 精算のための在籍確認で、索引行が残るのに操作者が閲覧の対象者でなかったGroupの通知。 */
export type SettlementMembershipIntegritySignal = MembershipIntegritySignal<
  typeof DENIED_INDEX_HIT
>;

/** 在籍確認の障害。原因・入力・識別子を持たない。呼出し側はTransaction全体をrollbackする。 */
export class SettlementMembershipUnavailable extends Error {
  constructor() {
    super('Settlement membership is unavailable');
    this.name = 'SettlementMembershipUnavailable';
  }
}

/** 精算の2つの用途が共有する依存。PoolとTransactionの制御を受け取らない。 */
export type SettlementMembershipDependencies =
  MembershipConfirmationDependencies<typeof DENIED_INDEX_HIT>;

const unavailable = () => new SettlementMembershipUnavailable();

/**
 * 精算の操作（申請・承認・却下・取り下げ）へ進めるかを、借りたTransactionで確かめるAdapter
 * （#454、Epic #451）。GMの表への`SELECT`だけを行う。確認の後は、呼出し側のTransactionが終わる
 * まで、退出・Group終了の開始・Ownerの交代は確定しない。精算と支出の行は、呼出し側がこの確認の
 * 後にLockする。
 */
export class PostgresSettlementOperationMembership {
  /**
   * @param dependencies 復号、索引の用途鍵、不整合の通知先。
   */
  constructor(
    private readonly dependencies: SettlementMembershipDependencies,
  ) {}

  /**
   * @param input 対象のGroupと操作者。不在のGroupも障害にしない。
   * @returns 本人の参照・参加順と現在のOwnerかを返す、操作用の在籍確認。
   * @throws SettlementMembershipUnavailable 入力の形、鍵、digestの障害。
   */
  prepare(
    input: MembershipConfirmationInput,
  ): Promise<
    PreparedMembershipConfirmation<SettlementOperationMembershipResult>
  > {
    return prepareMembershipConfirmation(this.dependencies, input, {
      judge: judgeSettlementOperation,
      signalKind: DENIED_INDEX_HIT,
      unavailable,
    });
  }
}

/**
 * 精算の参照へ進めるかを、借りたTransactionで確かめるAdapter（#454、Epic #451）。順序と
 * Transactionの扱いは操作用と同じ。呼出し側は、精算への関与の判定を終えるまでTransactionを
 * 保つ。
 */
export class PostgresSettlementViewingMembership {
  /**
   * @param dependencies 復号、索引の用途鍵、不整合の通知先。
   */
  constructor(
    private readonly dependencies: SettlementMembershipDependencies,
  ) {}

  /**
   * @param input 対象のGroupと閲覧者。不在のGroupも障害にしない。
   * @returns 本人の参照・参加順、Ownerの参照範囲を持つか、GroupがActiveかを返す、参照用の在籍確認。
   * @throws SettlementMembershipUnavailable 入力の形、鍵、digestの障害。
   */
  prepare(
    input: MembershipConfirmationInput,
  ): Promise<
    PreparedMembershipConfirmation<SettlementViewingMembershipResult>
  > {
    return prepareMembershipConfirmation(this.dependencies, input, {
      judge: judgeSettlementViewing,
      signalKind: DENIED_INDEX_HIT,
      unavailable,
    });
  }
}
