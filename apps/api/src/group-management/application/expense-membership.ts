import type { ActorSubject, Group } from '../domain/group.js';
import { viewerParticipantOf } from './use-cases/group-viewer-summary.js';

/**
 * 登録と参照に共通の、在籍の判断が否の結果。登録ではActiveなGroupのActive参加者でないこと、参照では
 * 閲覧の対象者でないことを表す。不在・非在籍・退出済み等の理由は持たない。
 */
type NotAvailable = Readonly<{
  /** 理由を区別しない否の結果。 */
  kind: 'NotAvailable';
}>;

/**
 * 支出の登録のための在籍の判断（ADR `expense-registration-consistency-and-protection` §1）。
 * Expense Recordingとは型を共有せず、同じ形をそれぞれが宣言する。
 */
export type ExpenseRegistrationMembershipResult =
  | Readonly<{
      /** 操作者はActiveなGroupのActive参加者である。 */
      kind: 'Confirmed';
      /** 確認時点のActive参加者の全員（操作者を含む1〜4人）。参加順の昇順。 */
      participants: readonly Readonly<{
        /** 再参加で再利用しないParticipant参照。 */
        participantId: string;
        /** 1以上の一意な参加順。 */
        joinOrder: number;
      }>[];
    }>
  | NotAvailable;

/** 支出の参照のための在籍の判断。閲覧できるという事実だけで、参加者の情報を持たない。 */
export type ExpenseViewingMembershipResult =
  | Readonly<{
      /** 閲覧者はGroupの支出を見てよい対象者である。 */
      kind: 'Confirmed';
    }>
  | NotAvailable;

/** 用途と理由によらず同じ、断る結果。 */
export const EXPENSE_MEMBERSHIP_NOT_AVAILABLE: NotAvailable = Object.freeze({
  kind: 'NotAvailable',
});

/**
 * 操作者が支出を登録できるかを判断する。Closing中とArchivedは、閲覧できる人でも断る（ADR #73 §3）。
 * @param group Lockで固定した版のGroup。索引のhitだけを根拠にしない再認可の対象。
 * @param actorSubject 認証で確立した操作者。
 * @returns Active参加者の全員、または理由を区別しない`NotAvailable`。
 */
export const judgeExpenseRegistration = (
  group: Group,
  actorSubject: ActorSubject,
): ExpenseRegistrationMembershipResult => {
  if (
    group.status !== 'Active' ||
    viewerParticipantOf(group, actorSubject) === null
  ) {
    return EXPENSE_MEMBERSHIP_NOT_AVAILABLE;
  }
  return Object.freeze({
    kind: 'Confirmed',
    participants: Object.freeze(
      group.participants
        .filter(({ status }) => status === 'Active')
        .map(({ id, joinOrder }) =>
          Object.freeze({ participantId: id.value, joinOrder }),
        )
        .sort((left, right) => left.joinOrder - right.joinOrder),
    ),
  });
};

/**
 * 閲覧者がGroupの支出を見られるかを判断する。対象者はGroup概要と同じ（Active参加者。
 * Archivedは`ownerAtArchive`だけ）。
 * @param group Lockで固定した版のGroup。
 * @param actorSubject 認証で確立した閲覧者。
 * @returns 閲覧できる事実、または理由を区別しない`NotAvailable`。
 */
export const judgeExpenseViewing = (
  group: Group,
  actorSubject: ActorSubject,
): ExpenseViewingMembershipResult =>
  viewerParticipantOf(group, actorSubject) === null
    ? EXPENSE_MEMBERSHIP_NOT_AVAILABLE
    : Object.freeze({ kind: 'Confirmed' });
