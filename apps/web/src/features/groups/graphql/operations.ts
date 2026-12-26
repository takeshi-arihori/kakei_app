/** 自分のGroup一覧（#305 §2）。Server ComponentがServer間でだけ送るQuery。 */
export const MY_GROUPS_DOCUMENT = /* GraphQL */ `
  query MyGroups {
    myGroups {
      items {
        groupId
        lifecycle
        myRole
        activeParticipantCount
        createdAt
        joinedAt
        deleteEligibleAt
      }
      hasMore
    }
  }
`;

/** Group作成（#305 §1）。Browserから同一Originの`/graphql`へだけ送るMutation。 */
export const CREATE_GROUP_DOCUMENT = /* GraphQL */ `
  mutation CreateGroup($input: CreateGroupInput!) {
    createGroup(input: $input) {
      groupId
    }
  }
`;

/** Group概要とOwner向けPending招待一覧（#331 §8）。初回はServer間、取消後の取り直しはBrowserから送るQuery。 */
export const GROUP_OVERVIEW_DOCUMENT = /* GraphQL */ `
  query GroupOverview($groupId: ID!) {
    group(groupId: $groupId) {
      groupId
      version
      lifecycle
      myRole
      activeParticipantCount
      createdAt
      joinedAt
      deleteEligibleAt
      pendingInvitations {
        items {
          invitationId
          invitedAt
          expiresAt
        }
        hasMore
      }
    }
  }
`;

/** Ownerによる招待取消（#331 §8）。Browserから同一Originの`/graphql`へだけ送るMutation。 */
export const CANCEL_INVITATION_DOCUMENT = /* GraphQL */ `
  mutation CancelInvitation($input: CancelInvitationInput!) {
    cancelInvitation(input: $input) {
      groupId
      invitationId
    }
  }
`;

/** Ownerのコード入力（#246 §2）。Browserから同一Originの`/graphql`へだけ送るMutation。 */
export const CREATE_INVITATION_DOCUMENT = /* GraphQL */ `
  mutation CreateInvitationFromRecipientCode(
    $input: CreateInvitationFromRecipientCodeInput!
  ) {
    createInvitationFromRecipientCode(input: $input) {
      groupId
      invitationId
    }
  }
`;
