/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type CreateGroupInput = {
  operationId: string | number;
};

export type GroupLifecycle =
  | 'ACTIVE'
  | 'ARCHIVED'
  | 'CANCELING'
  | 'CLOSING';

export type GroupRole =
  | 'OWNER'
  | 'PARTICIPANT';

export type RecipientCodeRevokeStatus =
  | 'ALREADY_INACTIVE'
  | 'REVOKED';

export type RecipientCodeState =
  | 'CONSUMED'
  | 'EXPIRED'
  | 'ISSUED'
  | 'REPLACED'
  | 'REVOKED';

export type RevokeRecipientCodeInput = {
  codeId: string | number;
};

export type MyGroupsQueryVariables = Exact<{ [key: string]: never; }>;


export type MyGroupsQuery = { myGroups: { hasMore: boolean, items: Array<{ groupId: string, lifecycle: GroupLifecycle, myRole: GroupRole, activeParticipantCount: number, createdAt: string, joinedAt: string, deleteEligibleAt: string | null }> } };

export type CreateGroupMutationVariables = Exact<{
  input: CreateGroupInput;
}>;


export type CreateGroupMutation = { createGroup: { groupId: string } };

export type MyRecipientCodeQueryVariables = Exact<{ [key: string]: never; }>;


export type MyRecipientCodeQuery = { myRecipientCode: { codeId: string, state: RecipientCodeState, expiresAt: string } | null };

export type IssueRecipientCodeMutationVariables = Exact<{ [key: string]: never; }>;


export type IssueRecipientCodeMutation = { issueRecipientCode: { code: string, codeId: string, expiresAt: string } };

export type RevokeRecipientCodeMutationVariables = Exact<{
  input: RevokeRecipientCodeInput;
}>;


export type RevokeRecipientCodeMutation = { revokeRecipientCode: { status: RecipientCodeRevokeStatus } };

export type ApiStatusQueryVariables = Exact<{ [key: string]: never; }>;


export type ApiStatusQuery = { apiStatus: { status: string } };
