/** 自分の招待コードの状態（#246 §2）。原値は返らない。Server間とBrowserの両方から送るQuery。 */
export const MY_RECIPIENT_CODE_DOCUMENT = /* GraphQL */ `
  query MyRecipientCode {
    myRecipientCode {
      codeId
      state
      expiresAt
    }
  }
`;

/** 招待コードの発行・明示の再発行（#246 §2）。原値はこの応答でだけ1回返る。Browserから同一Originの`/graphql`へだけ送る。 */
export const ISSUE_RECIPIENT_CODE_DOCUMENT = /* GraphQL */ `
  mutation IssueRecipientCode {
    issueRecipientCode {
      code
      codeId
      expiresAt
    }
  }
`;

/** 自分の招待コードの取消（#246 §2・§3）。Browserから同一Originの`/graphql`へだけ送る。 */
export const REVOKE_RECIPIENT_CODE_DOCUMENT = /* GraphQL */ `
  mutation RevokeRecipientCode($input: RevokeRecipientCodeInput!) {
    revokeRecipientCode(input: $input) {
      status
    }
  }
`;

/** 自分宛ての返事待ちの招待（#246 §2・§5）。初回はServer間、受諾後の取り直しはBrowserから送るQuery。 */
export const MY_PENDING_INVITATIONS_DOCUMENT = /* GraphQL */ `
  query MyPendingInvitations {
    myPendingInvitations {
      items {
        invitationId
        groupId
        groupVersion
        invitedAt
        expiresAt
        activeParticipantCount
      }
      hasMore
    }
  }
`;

/** 宛先本人の受諾（#246 §2・§3）。Browserから同一Originの`/graphql`へだけ送るMutation。 */
export const ACCEPT_INVITATION_DOCUMENT = /* GraphQL */ `
  mutation AcceptInvitation($input: AcceptInvitationInput!) {
    acceptInvitation(input: $input) {
      groupId
    }
  }
`;
