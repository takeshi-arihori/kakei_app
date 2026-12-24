import {
  PublicGraphQLError,
  type PublicGraphQLErrorCode,
} from '../../../presentation/graphql/public-graphql-error.js';
import type { SessionBoundRejection } from '../../../presentation/graphql/session-bound-operation.js';
import { GroupCommandApplicationError } from '../../application/group-command-service.js';
import {
  RecipientInvitationAcceptanceApplicationError,
  type RecipientInvitationAcceptanceApplicationErrorCode,
} from '../../application/use-cases/accept-recipient-invitation.js';
import {
  OwnerInvitationCancellationApplicationError,
  type OwnerInvitationCancellationApplicationErrorCode,
} from '../../application/use-cases/cancel-owner-invitation.js';
import {
  GroupOverviewApplicationError,
  type GroupOverviewApplicationErrorCode,
} from '../../application/use-cases/get-group-overview.js';
import type { RegisteredRecipientInvitationService } from '../../application/use-cases/registered-recipient-invitation-service.js';

/**
 * Group ManagementのApplication Errorを公開Errorへ写像する唯一のModule（#304 §5、#305 §1・§2）。
 * 公開するのはClientが行動を変えられる`OPERATION_MISMATCH`だけで、障害・内部の不整合
 * （`GROUP_ALREADY_EXISTS`を含む）と想定外例外は`SERVICE_UNAVAILABLE`へmaskする。
 * 原因例外・入力値・IDは公開Errorへ引き継がない。
 * @param error Use Caseまたは入出力変換から届いた未検証の例外。
 * @returns 許可Listのcodeだけを持つ公開Error。
 */
export const toPublicGroupError = (error: unknown): PublicGraphQLError =>
  error instanceof GroupCommandApplicationError &&
  error.code === 'OPERATION_MISMATCH'
    ? new PublicGraphQLError('OPERATION_MISMATCH')
    : new PublicGraphQLError('SERVICE_UNAVAILABLE');

/**
 * 原因によらず`SERVICE_UNAVAILABLE`へmaskする。本人Pending一覧はADR recipient-invitation-public-contract §3で
 * 追加のcodeを持たず、障害・版不一致・写像の失敗を一覧全体の失敗にする。
 * @returns `SERVICE_UNAVAILABLE`の公開Error。
 */
export const toPublicUnavailableError = (): PublicGraphQLError =>
  new PublicGraphQLError('SERVICE_UNAVAILABLE');

const acceptanceCodes: Readonly<
  Record<
    RecipientInvitationAcceptanceApplicationErrorCode,
    PublicGraphQLErrorCode
  >
> = Object.freeze({
  // 宛先索引のmiss、Invitationの不在・取消・受諾済み・期限切れ、Group非Active、満員、重複（ADR §3）。
  NOT_FOUND: 'NOT_FOUND',
  // 宛先索引でhitし、期待版が一致しない。
  CONFLICT: 'CONFLICT',
  OPERATION_MISMATCH: 'OPERATION_MISMATCH',
  // Presentationで期待版を先に検査するので通常は届かないが、届けば入力の誤りとして返す。
  INVALID_EXPECTED_VERSION: 'INVALID_INPUT',
  UNAVAILABLE: 'SERVICE_UNAVAILABLE',
});

/**
 * 受諾のApplication Errorを公開Errorへ写像する（ADR recipient-invitation-public-contract §3）。
 * Domainの拒否と権限外を`NOT_FOUND`へまとめ、版の不一致だけを`CONFLICT`にする。
 * 原因例外・入力値・IDは公開Errorへ引き継がない。
 * @param error Use Caseまたは結果の写像から届いた未検証の例外。
 * @returns 許可Listのcodeだけを持つ公開Error。想定外は`SERVICE_UNAVAILABLE`。
 */
export const toPublicAcceptanceError = (error: unknown): PublicGraphQLError =>
  error instanceof RecipientInvitationAcceptanceApplicationError &&
  Object.hasOwn(acceptanceCodes, error.code)
    ? new PublicGraphQLError(acceptanceCodes[error.code])
    : new PublicGraphQLError('SERVICE_UNAVAILABLE');

/**
 * コード入力の業務拒否（#333の型付き結果）。Use Caseの結果から、成功と、`SessionBoundOperation`が先に写像する
 * 共通の結果（本人性・CSRF・予約・障害）を除いて導くので、拒否の追加や綴りの誤りを型検査で検出できる。
 */
export type CodeEntryRejectionStatus = Exclude<
  Awaited<ReturnType<RegisteredRecipientInvitationService['create']>>['status'],
  'authenticated' | SessionBoundRejection['status']
>;

const codeEntryRejections: Readonly<
  Record<CodeEntryRejectionStatus, PublicGraphQLErrorCode>
> = Object.freeze({
  // コード・宛先・在籍・Ownerの拒否と権限外を区別しない（IC-PRE-3／4）。取消と違いNOT_FOUNDを公開する。
  'unavailable-to-actor': 'NOT_FOUND',
  // 有効なコードを持つそのGroupの在籍者だけが受ける期待版の不一致。コードは消費していない。
  conflict: 'CONFLICT',
  'operation-mismatch': 'OPERATION_MISMATCH',
});

/**
 * コード入力の業務拒否（#333の型付き結果）を公開Errorへ写像する（ADR §3）。共通の結果（本人性・CSRF・予約・障害）は
 * `SessionBoundOperation`が先に写像するので、ここには届かない。
 * @param status 専用leaseが返した、成功以外の操作固有の結果。
 * @returns 許可Listのcodeだけを持つ公開Error。想定外の結果は`SERVICE_UNAVAILABLE`。
 */
export const toPublicCodeEntryRejection = (
  status: CodeEntryRejectionStatus,
): PublicGraphQLError =>
  new PublicGraphQLError(
    Object.hasOwn(codeEntryRejections, status)
      ? codeEntryRejections[status]
      : 'SERVICE_UNAVAILABLE',
  );

const overviewCodes: Readonly<
  Record<GroupOverviewApplicationErrorCode, PublicGraphQLErrorCode>
> = Object.freeze({
  // 索引のmiss、Lock後の索引の消滅、再認可の否。不在と権限外を区別しない（GO-FAIL-1）。
  NOT_FOUND: 'NOT_FOUND',
  UNAVAILABLE: 'SERVICE_UNAVAILABLE',
});

/**
 * Group概要のApplication Errorを公開Errorへ写像する
 * （ADR group-overview-and-owner-invitation-cancel-contract §10）。
 * 原因例外・入力値・IDは公開Errorへ引き継がない。
 * @param error Use Caseまたは結果の写像から届いた未検証の例外。
 * @returns 許可Listのcodeだけを持つ公開Error。想定外は`SERVICE_UNAVAILABLE`。
 */
export const toPublicOverviewError = (error: unknown): PublicGraphQLError =>
  error instanceof GroupOverviewApplicationError &&
  Object.hasOwn(overviewCodes, error.code)
    ? new PublicGraphQLError(overviewCodes[error.code])
    : new PublicGraphQLError('SERVICE_UNAVAILABLE');

const cancellationCodes: Readonly<
  Record<
    OwnerInvitationCancellationApplicationErrorCode,
    PublicGraphQLErrorCode
  >
> = Object.freeze({
  // access索引のmissと、期待版の一致後のDomainの拒否（現在Ownerでない、非Active、招待の不在・終端・期限切れ）。
  NOT_FOUND: 'NOT_FOUND',
  // access索引でhitした在籍者だけが受ける、期待版の不一致。
  CONFLICT: 'CONFLICT',
  OPERATION_MISMATCH: 'OPERATION_MISMATCH',
  // Presentationで期待版を先に検査するので通常は届かないが、届けば入力の誤りとして返す。
  INVALID_EXPECTED_VERSION: 'INVALID_INPUT',
  UNAVAILABLE: 'SERVICE_UNAVAILABLE',
});

/**
 * Ownerの招待取消のApplication Errorを公開Errorへ写像する（同ADR §4・§10）。
 * 原因例外・入力値・IDは公開Errorへ引き継がない。
 * @param error Use Caseまたは結果の写像から届いた未検証の例外。
 * @returns 許可Listのcodeだけを持つ公開Error。想定外は`SERVICE_UNAVAILABLE`。
 */
export const toPublicCancellationError = (
  error: unknown,
): PublicGraphQLError =>
  error instanceof OwnerInvitationCancellationApplicationError &&
  Object.hasOwn(cancellationCodes, error.code)
    ? new PublicGraphQLError(cancellationCodes[error.code])
    : new PublicGraphQLError('SERVICE_UNAVAILABLE');
