/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type AcceptInvitationInput = {
  expectedVersion: number;
  groupId: string | number;
  invitationId: string | number;
  operationId: string | number;
};

export type CancelExpenseInput = {
  expectedVersion: number;
  expenseId: string | number;
  groupId: string | number;
  operationId: string | number;
  reason?: string | null | undefined;
};

export type CancelInvitationInput = {
  expectedVersion: number;
  groupId: string | number;
  invitationId: string | number;
  operationId: string | number;
};

export type CorrectExpenseInput = {
  allocations: Array<ExpenseAllocationInput>;
  amount: number;
  description?: string | null | undefined;
  expectedVersion: number;
  expenseId: string | number;
  groupId: string | number;
  occurredOn: string;
  operationId: string | number;
  payerParticipantId: string | number;
  reason?: string | null | undefined;
};

export type CreateGroupInput = {
  operationId: string | number;
};

export type CreateInvitationFromRecipientCodeInput = {
  code: string;
  expectedVersion: number;
  groupId: string | number;
  operationId: string | number;
};

export type ExpenseAllocationInput = {
  participantId: string | number;
  percentage: number;
};

export type ExpenseRevisionKind =
  | 'CANCELLED'
  | 'CORRECTED'
  | 'REGISTERED';

export type ExpenseStatus =
  | 'CANCELLED'
  | 'REGISTERED';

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

export type RegisterExpenseInput = {
  allocations: Array<ExpenseAllocationInput>;
  amount: number;
  description?: string | null | undefined;
  groupId: string | number;
  occurredOn: string;
  operationId: string | number;
  payerParticipantId: string | number;
};

export type RevokeRecipientCodeInput = {
  codeId: string | number;
};

export type GroupExpensesQueryVariables = Exact<{
  groupId: string | number;
  after?: string | number | null | undefined;
}>;


export type GroupExpensesQuery = { groupExpenses: { hasMore: boolean, items: Array<{ expenseId: string, occurredOn: string, registeredAt: string, amount: number, description: string | null, status: ExpenseStatus, isCorrected: boolean, payer: { participantId: string, joinOrder: number }, allocations: Array<{ percentage: number, burden: number, participant: { participantId: string, joinOrder: number } }> }> } };

export type GroupExpenseQueryVariables = Exact<{
  groupId: string | number;
  expenseId: string | number;
}>;


export type GroupExpenseQuery = { groupExpense: { version: number, viewerCanCorrect: boolean, viewerCanCancel: boolean, expense: { expenseId: string, occurredOn: string, registeredAt: string, amount: number, description: string | null, status: ExpenseStatus, isCorrected: boolean, payer: { participantId: string, joinOrder: number }, allocations: Array<{ percentage: number, burden: number, participant: { participantId: string, joinOrder: number } }> }, revisions: Array<{ version: number, kind: ExpenseRevisionKind, at: string, reason: string | null, occurredOn: string, amount: number, description: string | null, actor: { participantId: string, joinOrder: number } | null, payer: { participantId: string, joinOrder: number }, allocations: Array<{ percentage: number, burden: number, participant: { participantId: string, joinOrder: number } }> }> } };

export type ExpenseGroupQueryVariables = Exact<{
  groupId: string | number;
}>;


export type ExpenseGroupQuery = { group: { lifecycle: GroupLifecycle, activeParticipants: Array<{ participantId: string, joinOrder: number, isMe: boolean, isOwner: boolean }> } };

export type RegisterExpenseMutationVariables = Exact<{
  input: RegisterExpenseInput;
}>;


export type RegisterExpenseMutation = { registerExpense: { expenseId: string } };

export type CancelExpenseMutationVariables = Exact<{
  input: CancelExpenseInput;
}>;


export type CancelExpenseMutation = { cancelExpense: { expenseId: string } };

export type CorrectExpenseMutationVariables = Exact<{
  input: CorrectExpenseInput;
}>;


export type CorrectExpenseMutation = { correctExpense: { expenseId: string } };

export type MyGroupsQueryVariables = Exact<{ [key: string]: never; }>;


export type MyGroupsQuery = { myGroups: { hasMore: boolean, items: Array<{ groupId: string, lifecycle: GroupLifecycle, myRole: GroupRole, activeParticipantCount: number, createdAt: string, joinedAt: string, deleteEligibleAt: string | null }> } };

export type CreateGroupMutationVariables = Exact<{
  input: CreateGroupInput;
}>;


export type CreateGroupMutation = { createGroup: { groupId: string } };

export type GroupOverviewQueryVariables = Exact<{
  groupId: string | number;
}>;


export type GroupOverviewQuery = { group: { groupId: string, version: number, lifecycle: GroupLifecycle, myRole: GroupRole, activeParticipantCount: number, createdAt: string, joinedAt: string, deleteEligibleAt: string | null, pendingInvitations: { hasMore: boolean, items: Array<{ invitationId: string, invitedAt: string, expiresAt: string }> } | null } };

export type CancelInvitationMutationVariables = Exact<{
  input: CancelInvitationInput;
}>;


export type CancelInvitationMutation = { cancelInvitation: { groupId: string, invitationId: string } };

export type CreateInvitationFromRecipientCodeMutationVariables = Exact<{
  input: CreateInvitationFromRecipientCodeInput;
}>;


export type CreateInvitationFromRecipientCodeMutation = { createInvitationFromRecipientCode: { groupId: string, invitationId: string } };

export type MyRecipientCodeQueryVariables = Exact<{ [key: string]: never; }>;


export type MyRecipientCodeQuery = { myRecipientCode: { codeId: string, state: RecipientCodeState, expiresAt: string } | null };

export type IssueRecipientCodeMutationVariables = Exact<{ [key: string]: never; }>;


export type IssueRecipientCodeMutation = { issueRecipientCode: { code: string, codeId: string, expiresAt: string } };

export type RevokeRecipientCodeMutationVariables = Exact<{
  input: RevokeRecipientCodeInput;
}>;


export type RevokeRecipientCodeMutation = { revokeRecipientCode: { status: RecipientCodeRevokeStatus } };

export type MyPendingInvitationsQueryVariables = Exact<{ [key: string]: never; }>;


export type MyPendingInvitationsQuery = { myPendingInvitations: { hasMore: boolean, items: Array<{ invitationId: string, groupId: string, groupVersion: number, invitedAt: string, expiresAt: string, activeParticipantCount: number }> } };

export type AcceptInvitationMutationVariables = Exact<{
  input: AcceptInvitationInput;
}>;


export type AcceptInvitationMutation = { acceptInvitation: { groupId: string } };

export type ApiStatusQueryVariables = Exact<{ [key: string]: never; }>;


export type ApiStatusQuery = { apiStatus: { status: string } };
