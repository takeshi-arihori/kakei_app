import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { GroupInvitationRecipientIndexKeyPort } from '../../src/group-management/application/group-access-policy.js';
import type { SqlMigration } from '../../src/group-management/infrastructure/postgres/sql-migration.js';
import { importPurposeSeparatedDigest } from '../../src/shared/infrastructure/protected-record/index.js';

/**
 * 宛先索引のMigration 0013（#334）。Pending Invitationを保存するTestのMigration列へ加える。
 * @returns version 13のSqlMigration。本文は0013のSQL Fileをそのまま読む。
 */
export const groupInvitationRecipientIndexMigration =
  async (): Promise<SqlMigration> => ({
    version: 13,
    name: 'group-invitation-recipient-index',
    sql: await readFile(
      new URL(
        '../../migrations/group-management/0013_group_invitation_recipient_index.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  });

/**
 * Test専用のContext単位HMAC。他用途の鍵Materialと共有しない。
 * @param version 現行鍵版。読取候補も同じ1世代だけを返す。
 * @returns 書込・読取の両方を満たすFake Port。
 */
export const createTestGroupInvitationRecipientIndexKeys = (
  version = 'recipient-v1',
): GroupInvitationRecipientIndexKeyPort => {
  const material = randomBytes(32);
  const currentDigest: GroupInvitationRecipientIndexKeyPort['currentDigest'] = (
    input,
  ) =>
    Promise.resolve({
      digest: importPurposeSeparatedDigest(
        createHmac('sha256', material)
          .update(input.purpose)
          .update(input.canonicalInput)
          .digest(),
      ),
      digestKeyVersion: version,
    });
  return {
    currentDigest,
    candidateDigests: async (input) => [await currentDigest(input)],
  };
};
