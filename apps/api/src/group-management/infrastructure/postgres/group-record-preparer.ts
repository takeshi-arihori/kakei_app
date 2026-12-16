import type {
  ProtectedRecordCodec,
  ProtectedRecordEnvelope,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import { randomUUID } from 'node:crypto';

import {
  actorAccessIndexDigestInput,
  actorMembershipIndexDigestInput,
  invitationRecipientIndexDigestInput,
  type GroupActorMembershipIndexKeyPort,
  type GroupInvitationRecipientIndexKeyPort,
  type GroupPolicyDigestPort,
} from '../../application/group-access-policy.js';
import type {
  GroupCloseChange,
  InvitationChange,
  MembershipChange,
} from '../../application/group-repository.js';
import type { ActorSubject, Group } from '../../domain/group.js';
import { encodeGroupRecordPayload } from './group-record-payload.js';
import type { GroupStateWritePlan } from './group-storage-contracts.js';

export type ProtectedGroupRecordKind = Extract<
  ProtectedRecordHeader['recordKind'],
  | 'group'
  | 'participant'
  | 'invitation'
  | 'membership-history'
  | 'invitation-history'
  | 'group-close-history'
>;

export type PreparedProtectedRow = Readonly<{
  logicalRecordId: string;
  aggregateVersion: number;
  recordKind: ProtectedGroupRecordKind;
  envelope: ProtectedRecordEnvelope;
  createdAt: Date;
}>;

export type PreparedAccessIndexEntry = Readonly<{
  actorDigest: Uint8Array;
  digestKeyVersion: string;
}>;

export type PreparedGroupRecords = Readonly<{
  aggregate: PreparedProtectedRow;
  participants: readonly PreparedProtectedRow[];
  invitations: readonly PreparedProtectedRow[];
  membershipHistory: readonly PreparedProtectedRow[];
  invitationHistory: readonly PreparedProtectedRow[];
  closeHistory: readonly PreparedProtectedRow[];
  accessIndex: readonly PreparedAccessIndexEntry[];
  /** Actor単位Group索引。accessIndexと同じActor集合から現行鍵版だけで作る。 */
  membershipIndex: readonly PreparedAccessIndexEntry[];
  /**
   * 宛先索引。Active GroupのPending宛先のうちActive Participantでない者から、現行鍵版だけで作る。
   * 鍵Portを注入していないCompositionでは`null`で、Writerは表に触れない。
   */
  recipientIndex: readonly PreparedAccessIndexEntry[] | null;
}>;

export type GroupRecordPreparerOptions = Readonly<{
  codec: Pick<ProtectedRecordCodec, 'seal'>;
  accessIndexDigests: Pick<GroupPolicyDigestPort, 'digest'>;
  /** Context単位のActor単位Group索引鍵。書込は現行鍵版だけ。 */
  membershipIndexKeys: Pick<GroupActorMembershipIndexKeyPort, 'currentDigest'>;
  /**
   * Context単位の宛先索引鍵。書込は現行鍵版だけ。未注入なら宛先0人の保存だけを受け付け、
   * 宛先が1人以上いる保存はfail-closedにする（開発Compositionは#338から鍵を注入する）。
   */
  recipientIndexKeys?: Pick<
    GroupInvitationRecipientIndexKeyPort,
    'currentDigest'
  >;
  now?: () => Date;
  nextRecordId?: () => string;
}>;

const encoder = new TextEncoder();
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._:-]+$/;

const encodeParticipant = (participant: Group['participants'][number]) =>
  encoder.encode(
    JSON.stringify({
      payloadVersion: 1,
      id: participant.id.value,
      subject: participant.subject.value,
      joinedAt: participant.joinedAt.value,
      joinOrder: participant.joinOrder,
      status: participant.status,
      leftAt: participant.leftAt?.value ?? null,
    }),
  );

const encodeInvitation = (invitation: Group['invitations'][number]) =>
  encoder.encode(
    JSON.stringify({
      payloadVersion: 1,
      id: invitation.id.value,
      targetSubject: invitation.targetSubject.value,
      issuerParticipantId: invitation.issuerParticipantId.value,
      createdAt: invitation.createdAt.value,
      expiryAt: invitation.expiryAt.value,
      status: invitation.status,
      resultingParticipantId: invitation.resultingParticipantId?.value ?? null,
    }),
  );

const encodeMembershipChange = (change: MembershipChange) =>
  encoder.encode(
    JSON.stringify({
      payloadVersion: 1,
      kind: change.kind,
      participantId: change.participantId.value,
      at: change.at.value,
    }),
  );

const encodeInvitationChange = (change: InvitationChange) =>
  encoder.encode(
    JSON.stringify(
      change.kind === 'Created'
        ? {
            payloadVersion: 1,
            kind: change.kind,
            invitationId: change.invitationId.value,
            targetSubject: change.targetSubject.value,
            issuerParticipantId: change.issuerParticipantId.value,
            createdAt: change.createdAt.value,
            expiryAt: change.expiryAt.value,
          }
        : change.kind === 'Cancelled'
          ? {
              payloadVersion: 1,
              kind: change.kind,
              invitationId: change.invitationId.value,
              at: change.at.value,
            }
          : {
              payloadVersion: 1,
              kind: change.kind,
              invitationId: change.invitationId.value,
              participantId: change.participantId.value,
              at: change.at.value,
            },
    ),
  );

const encodeGroupCloseChange = (change: GroupCloseChange) => {
  const value = (instant: { value: string }) => instant.value;
  if (change.kind === 'ClosingStarted') {
    return encoder.encode(
      JSON.stringify({
        payloadVersion: 1,
        kind: change.kind,
        closeIntentId: change.closeIntentId.value,
        cutoff: value(change.cutoff),
        startedBy: change.startedBy.value,
        startedFromVersion: change.startedFromVersion,
      }),
    );
  }
  if (change.kind === 'CloseFenceReceiptRecorded') {
    const item = change.receipt;
    return encoder.encode(
      JSON.stringify({
        payloadVersion: 1,
        kind: change.kind,
        receipt: {
          kind: item.kind,
          groupId: item.groupId.value,
          closeIntentId: item.closeIntentId.value,
          context: item.context,
          cutoff: value(item.cutoff),
          fenceVersion: item.fenceVersion,
          completedAt: value(item.completedAt),
          eligible: item.eligible,
        },
      }),
    );
  }
  if (change.kind === 'CloseUnfenceReceiptRecorded') {
    const item = change.receipt;
    return encoder.encode(
      JSON.stringify({
        payloadVersion: 1,
        kind: change.kind,
        receipt: {
          kind: item.kind,
          groupId: item.groupId.value,
          closeIntentId: item.closeIntentId.value,
          context: item.context,
          cutoff: value(item.cutoff),
          fenceVersion: item.fenceVersion,
          completedAt: value(item.completedAt),
        },
      }),
    );
  }
  if (
    change.kind === 'ClosingCancellationReserved' ||
    change.kind === 'ClosingCancelled'
  ) {
    return encoder.encode(
      JSON.stringify({
        payloadVersion: 1,
        kind: change.kind,
        closeIntentId: change.closeIntentId.value,
      }),
    );
  }
  return encoder.encode(
    JSON.stringify({
      payloadVersion: 1,
      kind: change.kind,
      closeIntentId: change.closeIntentId.value,
      ownerAtArchiveParticipantId: change.ownerAtArchiveParticipantId.value,
      archivedAt: value(change.archivedAt),
      deleteEligibleAt: value(change.deleteEligibleAt),
      archivedFromVersion: change.archivedFromVersion,
      receiptVersions: change.receiptVersions,
    }),
  );
};

const uniqueSubjects = (
  subjects: readonly ActorSubject[],
): readonly ActorSubject[] => [
  ...new Map(subjects.map((subject) => [subject.value, subject])).values(),
];

const actorsAllowedByCurrentGroupState = (group: Group) => {
  const participants =
    group.status === 'Archived'
      ? group.participants.filter((participant) =>
          participant.id.equals(group.ownerAtArchiveParticipantId!),
        )
      : group.participants.filter(({ status }) => status === 'Active');
  return uniqueSubjects(participants.map(({ subject }) => subject));
};

/**
 * 宛先索引に載せる集合（ADR `recipient-invitation-public-contract` §5）。GroupがActiveで、
 * Pendingの宛先のうち、そのGroupのActive Participantでない者。Writerに業務時刻の判断を
 * 持ち込まないため、期限では絞らない。
 */
const pendingRecipientsOutsideActiveParticipants = (group: Group) => {
  if (group.status !== 'Active') {
    return [];
  }
  const activeSubjects = new Set(
    group.participants
      .filter(({ status }) => status === 'Active')
      .map(({ subject }) => subject.value),
  );
  return uniqueSubjects(
    group.invitations
      .filter(
        ({ status, targetSubject }) =>
          status === 'Pending' && !activeSubjects.has(targetSubject.value),
      )
      .map(({ targetSubject }) => targetSubject),
  );
};

/** 準備中にProviderの現行鍵が切り替わっても、1つのGroupの行を複数の鍵版へ分けない。 */
const assertSingleKeyVersion = (
  entries: readonly PreparedAccessIndexEntry[],
): void => {
  if (
    new Set(entries.map(({ digestKeyVersion }) => digestKeyVersion)).size > 1
  ) {
    throw new TypeError('Mixed index key versions');
  }
};

/** 既存索引と新索引で同じ検証を行い、不正値は保存全体をrollbackさせる。 */
const validIndexEntry = (
  value: Readonly<{ digest: Uint8Array; digestKeyVersion: string }>,
): PreparedAccessIndexEntry => {
  if (
    !(value.digest instanceof Uint8Array) ||
    value.digest.length === 0 ||
    typeof value.digestKeyVersion !== 'string' ||
    !KEY_VERSION_PATTERN.test(value.digestKeyVersion)
  ) {
    throw new TypeError('Invalid index digest');
  }
  return {
    actorDigest: value.digest,
    digestKeyVersion: value.digestKeyVersion,
  };
};

export class GroupRecordPreparer {
  constructor(private readonly options: GroupRecordPreparerOptions) {}

  /**
   * @param request operation形式と独立した状態/履歴/索引計画。
   * @param version 同じTransactionのCASで決める正の保存版。
   * @returns 既存Envelope形式の保護行と用途別索引。
   * @throws Error ID/時刻/暗号/索引障害。ownerが部分保存をrollbackする。
   */
  async prepare(
    request: GroupStateWritePlan,
    version: number,
  ): Promise<PreparedGroupRecords> {
    const createdAt = this.timestamp();
    const groupId = request.group.id.value;
    const aggregate = await this.protect(
      groupId,
      version,
      'group',
      encodeGroupRecordPayload(request.group),
      createdAt,
    );
    const participants = await Promise.all(
      request.group.participants.map((participant) =>
        this.protect(
          groupId,
          version,
          'participant',
          encodeParticipant(participant),
          createdAt,
        ),
      ),
    );
    const invitations = await Promise.all(
      request.group.invitations.map((invitation) =>
        this.protect(
          groupId,
          version,
          'invitation',
          encodeInvitation(invitation),
          createdAt,
        ),
      ),
    );
    const membershipHistory = await Promise.all(
      request.membershipChanges.map((change) =>
        this.protect(
          groupId,
          version,
          'membership-history',
          encodeMembershipChange(change),
          createdAt,
        ),
      ),
    );
    const invitationHistory = await Promise.all(
      request.invitationChanges.map((change) =>
        this.protect(
          groupId,
          version,
          'invitation-history',
          encodeInvitationChange(change),
          createdAt,
        ),
      ),
    );
    const closeHistory = await Promise.all(
      request.groupCloseChanges.map((change) =>
        this.protect(
          groupId,
          version,
          'group-close-history',
          encodeGroupCloseChange(change),
          createdAt,
        ),
      ),
    );
    const indexedActors = actorsAllowedByCurrentGroupState(request.group);
    const accessIndex = await Promise.all(
      indexedActors.map(async (actorSubject) =>
        validIndexEntry(
          await this.options.accessIndexDigests.digest({
            ...actorAccessIndexDigestInput(request.group.id, actorSubject),
          }),
        ),
      ),
    );
    const membershipIndex = await Promise.all(
      indexedActors.map(async (actorSubject) =>
        validIndexEntry(
          await this.options.membershipIndexKeys.currentDigest(
            actorMembershipIndexDigestInput(actorSubject),
          ),
        ),
      ),
    );
    assertSingleKeyVersion(membershipIndex);
    const recipientIndex = await this.prepareRecipientIndex(
      pendingRecipientsOutsideActiveParticipants(request.group),
    );

    return {
      aggregate,
      participants,
      invitations,
      membershipHistory,
      invitationHistory,
      closeHistory,
      accessIndex,
      membershipIndex,
      recipientIndex,
    };
  }

  /**
   * @param recipients 宛先索引に載せる重複のない宛先。
   * @returns 現行鍵版だけの索引行。鍵Port未注入かつ宛先0人なら、表に触れない印の`null`。
   * @throws TypeError 鍵Port未注入で宛先が1人以上いる、または不正なdigest・鍵版の混在。
   */
  private async prepareRecipientIndex(
    recipients: readonly ActorSubject[],
  ): Promise<readonly PreparedAccessIndexEntry[] | null> {
    const keys = this.options.recipientIndexKeys;
    if (keys === undefined) {
      if (recipients.length > 0) {
        throw new TypeError('Invitation recipient index keys are not provided');
      }
      return null;
    }
    const entries = await Promise.all(
      recipients.map(async (recipient) =>
        validIndexEntry(
          await keys.currentDigest(
            invitationRecipientIndexDigestInput(recipient),
          ),
        ),
      ),
    );
    assertSingleKeyVersion(entries);
    return entries;
  }

  private async protect(
    groupId: string,
    aggregateVersion: number,
    recordKind: ProtectedGroupRecordKind,
    plaintext: Uint8Array,
    createdAt: Date,
  ): Promise<PreparedProtectedRow> {
    const logicalRecordId = this.recordId();
    const envelope = await this.options.codec.seal({
      header: {
        envelopeVersion: 1n,
        algorithmId: 'AES-256-GCM',
        app: 'kakei_app',
        contextName: 'group-management',
        recordKind,
        groupId,
        logicalRecordId,
        schemaVersion: 1n,
        aggregateVersion: BigInt(aggregateVersion),
        revisionOrdinal: null,
      },
      plaintext,
    });

    return {
      logicalRecordId,
      aggregateVersion,
      recordKind,
      envelope,
      createdAt,
    };
  }

  private timestamp(): Date {
    const value = this.options.now?.() ?? new Date();
    if (Number.isNaN(value.getTime())) {
      throw new TypeError('Invalid storage timestamp');
    }
    return value;
  }

  private recordId(): string {
    const value = (this.options.nextRecordId ?? randomUUID)();
    if (!UUID_PATTERN.test(value)) {
      throw new TypeError('Invalid protected record ID');
    }
    return value;
  }
}
