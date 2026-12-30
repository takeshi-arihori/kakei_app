import type {
  ActorSubject,
  Group,
  ParticipantSnapshot,
} from '../domain/group.js';
import { viewerParticipantOf } from './use-cases/group-viewer-summary.js';

/**
 * 全用途に共通の、在籍の判断が否の結果。登録と変更ではActiveなGroupのActive参加者でないこと、
 * 参照では閲覧の対象者でないことを表す。不在・非在籍・退出済み等の理由は持たない。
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

/**
 * 支出の変更（訂正・取消）のための在籍の判断。本人の事実だけを返し、支出の登録者かどうかは、支出を
 * 所有する呼出し側が判定する。
 */
export type ExpenseChangeMembershipResult =
  | Readonly<{
      /** 操作者はActiveなGroupのActive参加者である。変更の権限があることまでは表さない。 */
      kind: 'Confirmed';
      /** 操作者の現在のParticipant参照。再参加した人では、以前の参照と違う。 */
      participantId: string;
      /** 操作者の1以上の一意な参加順。 */
      joinOrder: number;
      /** 操作者が、Lockで固定した時点のOwnerか。 */
      isCurrentOwner: boolean;
    }>
  | NotAvailable;

/**
 * 支出1件の詳細の参照のための在籍の判断。閲覧者が変更の操作をできるかを、呼出し側が決めるための
 * 事実を含む。参加者の情報は持たない。
 */
export type ExpenseDetailViewingMembershipResult =
  | Readonly<{
      /** 閲覧者はGroupの支出を見てよい対象者である。 */
      kind: 'Confirmed';
      /** 閲覧者が現在のOwnerか。Archivedには現在のOwnerがいないので、`ownerAtArchive`でもfalse。 */
      isCurrentOwner: boolean;
      /** GroupがActiveか。Closing中（取消中を含む）とArchivedはfalse。 */
      isGroupActive: boolean;
    }>
  | NotAvailable;

/** 用途と理由によらず同じ、断る結果。 */
export const EXPENSE_MEMBERSHIP_NOT_AVAILABLE: NotAvailable = Object.freeze({
  kind: 'NotAvailable',
});

const isCurrentOwner = (
  group: Group,
  participant: ParticipantSnapshot,
): boolean => group.ownerParticipantId?.equals(participant.id) ?? false;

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

/**
 * 操作者が支出の変更（訂正・取消）へ進めるかを判断する。Closing中とArchivedは、Ownerでも断る。
 * @param group Lockで固定した版のGroup。索引のhitだけを根拠にしない再認可の対象。
 * @param actorSubject 認証で確立した操作者。
 * @returns 本人の参照・参加順と現在のOwnerか、または理由を区別しない`NotAvailable`。
 */
export const judgeExpenseChange = (
  group: Group,
  actorSubject: ActorSubject,
): ExpenseChangeMembershipResult => {
  const actor = viewerParticipantOf(group, actorSubject);
  return group.status !== 'Active' || actor === null
    ? EXPENSE_MEMBERSHIP_NOT_AVAILABLE
    : Object.freeze({
        kind: 'Confirmed',
        participantId: actor.id.value,
        joinOrder: actor.joinOrder,
        isCurrentOwner: isCurrentOwner(group, actor),
      });
};

/**
 * 閲覧者が支出1件の詳細を見られるかを判断する。対象者は`judgeExpenseViewing`と同じ。
 * @param group Lockで固定した版のGroup。
 * @param actorSubject 認証で確立した閲覧者。
 * @returns 現在のOwnerかとGroupがActiveか、または理由を区別しない`NotAvailable`。
 */
export const judgeExpenseDetailViewing = (
  group: Group,
  actorSubject: ActorSubject,
): ExpenseDetailViewingMembershipResult => {
  const viewer = viewerParticipantOf(group, actorSubject);
  return viewer === null
    ? EXPENSE_MEMBERSHIP_NOT_AVAILABLE
    : Object.freeze({
        kind: 'Confirmed',
        isCurrentOwner: isCurrentOwner(group, viewer),
        isGroupActive: group.status === 'Active',
      });
};
