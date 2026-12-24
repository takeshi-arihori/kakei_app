import { GraphQLResolveInfo } from 'graphql';
export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
export type RequireFields<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]> };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
};

export type AcceptInvitationInput = {
  expectedVersion: Scalars['Int']['input'];
  groupId: Scalars['ID']['input'];
  invitationId: Scalars['ID']['input'];
  operationId: Scalars['ID']['input'];
};

export type AcceptInvitationResult = {
  __typename?: 'AcceptInvitationResult';
  groupId: Scalars['ID']['output'];
};

export type ApiStatus = {
  __typename?: 'ApiStatus';
  status: Scalars['String']['output'];
};

export type CancelInvitationInput = {
  expectedVersion: Scalars['Int']['input'];
  groupId: Scalars['ID']['input'];
  invitationId: Scalars['ID']['input'];
  operationId: Scalars['ID']['input'];
};

export type CancelInvitationResult = {
  __typename?: 'CancelInvitationResult';
  groupId: Scalars['ID']['output'];
  invitationId: Scalars['ID']['output'];
};

export type CreateGroupInput = {
  operationId: Scalars['ID']['input'];
};

export type CreateGroupResult = {
  __typename?: 'CreateGroupResult';
  groupId: Scalars['ID']['output'];
};

export type CreateInvitationFromRecipientCodeInput = {
  code: Scalars['String']['input'];
  expectedVersion: Scalars['Int']['input'];
  groupId: Scalars['ID']['input'];
  operationId: Scalars['ID']['input'];
};

export type CreateInvitationFromRecipientCodeResult = {
  __typename?: 'CreateInvitationFromRecipientCodeResult';
  groupId: Scalars['ID']['output'];
  invitationId: Scalars['ID']['output'];
};

export enum GroupLifecycle {
  Active = 'ACTIVE',
  Archived = 'ARCHIVED',
  Canceling = 'CANCELING',
  Closing = 'CLOSING'
}

export type GroupOverview = {
  __typename?: 'GroupOverview';
  activeParticipantCount: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  deleteEligibleAt?: Maybe<Scalars['String']['output']>;
  groupId: Scalars['ID']['output'];
  joinedAt: Scalars['String']['output'];
  lifecycle: GroupLifecycle;
  myRole: GroupRole;
  pendingInvitations?: Maybe<GroupPendingInvitationList>;
  version: Scalars['Int']['output'];
};

export type GroupPendingInvitation = {
  __typename?: 'GroupPendingInvitation';
  expiresAt: Scalars['String']['output'];
  invitationId: Scalars['ID']['output'];
  invitedAt: Scalars['String']['output'];
};

export type GroupPendingInvitationList = {
  __typename?: 'GroupPendingInvitationList';
  hasMore: Scalars['Boolean']['output'];
  items: Array<GroupPendingInvitation>;
};

export enum GroupRole {
  Owner = 'OWNER',
  Participant = 'PARTICIPANT'
}

export type IssueRecipientCodeResult = {
  __typename?: 'IssueRecipientCodeResult';
  code: Scalars['String']['output'];
  codeId: Scalars['ID']['output'];
  expiresAt: Scalars['String']['output'];
};

export type Mutation = {
  __typename?: 'Mutation';
  acceptInvitation: AcceptInvitationResult;
  cancelInvitation: CancelInvitationResult;
  createGroup: CreateGroupResult;
  createInvitationFromRecipientCode: CreateInvitationFromRecipientCodeResult;
  issueRecipientCode: IssueRecipientCodeResult;
  revokeRecipientCode: RevokeRecipientCodeResult;
};


export type MutationAcceptInvitationArgs = {
  input: AcceptInvitationInput;
};


export type MutationCancelInvitationArgs = {
  input: CancelInvitationInput;
};


export type MutationCreateGroupArgs = {
  input: CreateGroupInput;
};


export type MutationCreateInvitationFromRecipientCodeArgs = {
  input: CreateInvitationFromRecipientCodeInput;
};


export type MutationRevokeRecipientCodeArgs = {
  input: RevokeRecipientCodeInput;
};

export type MyGroupList = {
  __typename?: 'MyGroupList';
  hasMore: Scalars['Boolean']['output'];
  items: Array<MyGroupSummary>;
};

export type MyGroupSummary = {
  __typename?: 'MyGroupSummary';
  activeParticipantCount: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  deleteEligibleAt?: Maybe<Scalars['String']['output']>;
  groupId: Scalars['ID']['output'];
  joinedAt: Scalars['String']['output'];
  lifecycle: GroupLifecycle;
  myRole: GroupRole;
  version: Scalars['Int']['output'];
};

export type MyPendingInvitation = {
  __typename?: 'MyPendingInvitation';
  activeParticipantCount: Scalars['Int']['output'];
  expiresAt: Scalars['String']['output'];
  groupId: Scalars['ID']['output'];
  groupVersion: Scalars['Int']['output'];
  invitationId: Scalars['ID']['output'];
  invitedAt: Scalars['String']['output'];
};

export type MyPendingInvitationList = {
  __typename?: 'MyPendingInvitationList';
  hasMore: Scalars['Boolean']['output'];
  items: Array<MyPendingInvitation>;
};

export type Query = {
  __typename?: 'Query';
  apiStatus: ApiStatus;
  group: GroupOverview;
  myGroups: MyGroupList;
  myPendingInvitations: MyPendingInvitationList;
  myRecipientCode?: Maybe<RecipientCodeStatus>;
};


export type QueryGroupArgs = {
  groupId: Scalars['ID']['input'];
};

export enum RecipientCodeRevokeStatus {
  AlreadyInactive = 'ALREADY_INACTIVE',
  Revoked = 'REVOKED'
}

export enum RecipientCodeState {
  Consumed = 'CONSUMED',
  Expired = 'EXPIRED',
  Issued = 'ISSUED',
  Replaced = 'REPLACED',
  Revoked = 'REVOKED'
}

export type RecipientCodeStatus = {
  __typename?: 'RecipientCodeStatus';
  codeId: Scalars['ID']['output'];
  expiresAt: Scalars['String']['output'];
  state: RecipientCodeState;
};

export type RevokeRecipientCodeInput = {
  codeId: Scalars['ID']['input'];
};

export type RevokeRecipientCodeResult = {
  __typename?: 'RevokeRecipientCodeResult';
  status: RecipientCodeRevokeStatus;
};



export type ResolverTypeWrapper<T> = Promise<T> | T;


export type ResolverWithResolve<TResult, TParent, TContext, TArgs> = {
  resolve: ResolverFn<TResult, TParent, TContext, TArgs>;
};
export type Resolver<TResult, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> = ResolverFn<TResult, TParent, TContext, TArgs> | ResolverWithResolve<TResult, TParent, TContext, TArgs>;

export type ResolverFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => Promise<TResult> | TResult;

export type SubscriptionSubscribeFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => AsyncIterable<TResult> | Promise<AsyncIterable<TResult>>;

export type SubscriptionResolveFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => TResult | Promise<TResult>;

export interface SubscriptionSubscriberObject<TResult, TKey extends string, TParent, TContext, TArgs> {
  subscribe: SubscriptionSubscribeFn<{ [key in TKey]: TResult }, TParent, TContext, TArgs>;
  resolve?: SubscriptionResolveFn<TResult, { [key in TKey]: TResult }, TContext, TArgs>;
}

export interface SubscriptionResolverObject<TResult, TParent, TContext, TArgs> {
  subscribe: SubscriptionSubscribeFn<any, TParent, TContext, TArgs>;
  resolve: SubscriptionResolveFn<TResult, any, TContext, TArgs>;
}

export type SubscriptionObject<TResult, TKey extends string, TParent, TContext, TArgs> =
  | SubscriptionSubscriberObject<TResult, TKey, TParent, TContext, TArgs>
  | SubscriptionResolverObject<TResult, TParent, TContext, TArgs>;

export type SubscriptionResolver<TResult, TKey extends string, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> =
  | ((...args: any[]) => SubscriptionObject<TResult, TKey, TParent, TContext, TArgs>)
  | SubscriptionObject<TResult, TKey, TParent, TContext, TArgs>;

export type TypeResolveFn<TTypes, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>> = (
  parent: TParent,
  context: TContext,
  info: GraphQLResolveInfo
) => Maybe<TTypes> | Promise<Maybe<TTypes>>;

export type IsTypeOfResolverFn<T = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>> = (obj: T, context: TContext, info: GraphQLResolveInfo) => boolean | Promise<boolean>;

export type NextResolverFn<T> = () => Promise<T>;

export type DirectiveResolverFn<TResult = Record<PropertyKey, never>, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> = (
  next: NextResolverFn<TResult>,
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => TResult | Promise<TResult>;





/** Mapping between all available schema types and the resolvers types */
export type ResolversTypes = {
  AcceptInvitationInput: AcceptInvitationInput;
  AcceptInvitationResult: ResolverTypeWrapper<AcceptInvitationResult>;
  ApiStatus: ResolverTypeWrapper<ApiStatus>;
  Boolean: ResolverTypeWrapper<Scalars['Boolean']['output']>;
  CancelInvitationInput: CancelInvitationInput;
  CancelInvitationResult: ResolverTypeWrapper<CancelInvitationResult>;
  CreateGroupInput: CreateGroupInput;
  CreateGroupResult: ResolverTypeWrapper<CreateGroupResult>;
  CreateInvitationFromRecipientCodeInput: CreateInvitationFromRecipientCodeInput;
  CreateInvitationFromRecipientCodeResult: ResolverTypeWrapper<CreateInvitationFromRecipientCodeResult>;
  GroupLifecycle: GroupLifecycle;
  GroupOverview: ResolverTypeWrapper<GroupOverview>;
  GroupPendingInvitation: ResolverTypeWrapper<GroupPendingInvitation>;
  GroupPendingInvitationList: ResolverTypeWrapper<GroupPendingInvitationList>;
  GroupRole: GroupRole;
  ID: ResolverTypeWrapper<Scalars['ID']['output']>;
  Int: ResolverTypeWrapper<Scalars['Int']['output']>;
  IssueRecipientCodeResult: ResolverTypeWrapper<IssueRecipientCodeResult>;
  Mutation: ResolverTypeWrapper<Record<PropertyKey, never>>;
  MyGroupList: ResolverTypeWrapper<MyGroupList>;
  MyGroupSummary: ResolverTypeWrapper<MyGroupSummary>;
  MyPendingInvitation: ResolverTypeWrapper<MyPendingInvitation>;
  MyPendingInvitationList: ResolverTypeWrapper<MyPendingInvitationList>;
  Query: ResolverTypeWrapper<Record<PropertyKey, never>>;
  RecipientCodeRevokeStatus: RecipientCodeRevokeStatus;
  RecipientCodeState: RecipientCodeState;
  RecipientCodeStatus: ResolverTypeWrapper<RecipientCodeStatus>;
  RevokeRecipientCodeInput: RevokeRecipientCodeInput;
  RevokeRecipientCodeResult: ResolverTypeWrapper<RevokeRecipientCodeResult>;
  String: ResolverTypeWrapper<Scalars['String']['output']>;
};

/** Mapping between all available schema types and the resolvers parents */
export type ResolversParentTypes = {
  AcceptInvitationInput: AcceptInvitationInput;
  AcceptInvitationResult: AcceptInvitationResult;
  ApiStatus: ApiStatus;
  Boolean: Scalars['Boolean']['output'];
  CancelInvitationInput: CancelInvitationInput;
  CancelInvitationResult: CancelInvitationResult;
  CreateGroupInput: CreateGroupInput;
  CreateGroupResult: CreateGroupResult;
  CreateInvitationFromRecipientCodeInput: CreateInvitationFromRecipientCodeInput;
  CreateInvitationFromRecipientCodeResult: CreateInvitationFromRecipientCodeResult;
  GroupOverview: GroupOverview;
  GroupPendingInvitation: GroupPendingInvitation;
  GroupPendingInvitationList: GroupPendingInvitationList;
  ID: Scalars['ID']['output'];
  Int: Scalars['Int']['output'];
  IssueRecipientCodeResult: IssueRecipientCodeResult;
  Mutation: Record<PropertyKey, never>;
  MyGroupList: MyGroupList;
  MyGroupSummary: MyGroupSummary;
  MyPendingInvitation: MyPendingInvitation;
  MyPendingInvitationList: MyPendingInvitationList;
  Query: Record<PropertyKey, never>;
  RecipientCodeStatus: RecipientCodeStatus;
  RevokeRecipientCodeInput: RevokeRecipientCodeInput;
  RevokeRecipientCodeResult: RevokeRecipientCodeResult;
  String: Scalars['String']['output'];
};

export type AcceptInvitationResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['AcceptInvitationResult'] = ResolversParentTypes['AcceptInvitationResult']> = {
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type ApiStatusResolvers<ContextType = any, ParentType extends ResolversParentTypes['ApiStatus'] = ResolversParentTypes['ApiStatus']> = {
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CancelInvitationResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['CancelInvitationResult'] = ResolversParentTypes['CancelInvitationResult']> = {
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invitationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type CreateGroupResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['CreateGroupResult'] = ResolversParentTypes['CreateGroupResult']> = {
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type CreateInvitationFromRecipientCodeResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['CreateInvitationFromRecipientCodeResult'] = ResolversParentTypes['CreateInvitationFromRecipientCodeResult']> = {
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invitationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type GroupOverviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['GroupOverview'] = ResolversParentTypes['GroupOverview']> = {
  activeParticipantCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deleteEligibleAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  joinedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lifecycle?: Resolver<ResolversTypes['GroupLifecycle'], ParentType, ContextType>;
  myRole?: Resolver<ResolversTypes['GroupRole'], ParentType, ContextType>;
  pendingInvitations?: Resolver<Maybe<ResolversTypes['GroupPendingInvitationList']>, ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GroupPendingInvitationResolvers<ContextType = any, ParentType extends ResolversParentTypes['GroupPendingInvitation'] = ResolversParentTypes['GroupPendingInvitation']> = {
  expiresAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  invitationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invitedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type GroupPendingInvitationListResolvers<ContextType = any, ParentType extends ResolversParentTypes['GroupPendingInvitationList'] = ResolversParentTypes['GroupPendingInvitationList']> = {
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['GroupPendingInvitation']>, ParentType, ContextType>;
};

export type IssueRecipientCodeResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['IssueRecipientCodeResult'] = ResolversParentTypes['IssueRecipientCodeResult']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  codeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type MutationResolvers<ContextType = any, ParentType extends ResolversParentTypes['Mutation'] = ResolversParentTypes['Mutation']> = {
  acceptInvitation?: Resolver<ResolversTypes['AcceptInvitationResult'], ParentType, ContextType, RequireFields<MutationAcceptInvitationArgs, 'input'>>;
  cancelInvitation?: Resolver<ResolversTypes['CancelInvitationResult'], ParentType, ContextType, RequireFields<MutationCancelInvitationArgs, 'input'>>;
  createGroup?: Resolver<ResolversTypes['CreateGroupResult'], ParentType, ContextType, RequireFields<MutationCreateGroupArgs, 'input'>>;
  createInvitationFromRecipientCode?: Resolver<ResolversTypes['CreateInvitationFromRecipientCodeResult'], ParentType, ContextType, RequireFields<MutationCreateInvitationFromRecipientCodeArgs, 'input'>>;
  issueRecipientCode?: Resolver<ResolversTypes['IssueRecipientCodeResult'], ParentType, ContextType>;
  revokeRecipientCode?: Resolver<ResolversTypes['RevokeRecipientCodeResult'], ParentType, ContextType, RequireFields<MutationRevokeRecipientCodeArgs, 'input'>>;
};

export type MyGroupListResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyGroupList'] = ResolversParentTypes['MyGroupList']> = {
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['MyGroupSummary']>, ParentType, ContextType>;
};

export type MyGroupSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyGroupSummary'] = ResolversParentTypes['MyGroupSummary']> = {
  activeParticipantCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deleteEligibleAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  joinedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lifecycle?: Resolver<ResolversTypes['GroupLifecycle'], ParentType, ContextType>;
  myRole?: Resolver<ResolversTypes['GroupRole'], ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type MyPendingInvitationResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyPendingInvitation'] = ResolversParentTypes['MyPendingInvitation']> = {
  activeParticipantCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  groupId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  groupVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  invitationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invitedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type MyPendingInvitationListResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyPendingInvitationList'] = ResolversParentTypes['MyPendingInvitationList']> = {
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['MyPendingInvitation']>, ParentType, ContextType>;
};

export type QueryResolvers<ContextType = any, ParentType extends ResolversParentTypes['Query'] = ResolversParentTypes['Query']> = {
  apiStatus?: Resolver<ResolversTypes['ApiStatus'], ParentType, ContextType>;
  group?: Resolver<ResolversTypes['GroupOverview'], ParentType, ContextType, RequireFields<QueryGroupArgs, 'groupId'>>;
  myGroups?: Resolver<ResolversTypes['MyGroupList'], ParentType, ContextType>;
  myPendingInvitations?: Resolver<ResolversTypes['MyPendingInvitationList'], ParentType, ContextType>;
  myRecipientCode?: Resolver<Maybe<ResolversTypes['RecipientCodeStatus']>, ParentType, ContextType>;
};

export type RecipientCodeStatusResolvers<ContextType = any, ParentType extends ResolversParentTypes['RecipientCodeStatus'] = ResolversParentTypes['RecipientCodeStatus']> = {
  codeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['RecipientCodeState'], ParentType, ContextType>;
};

export type RevokeRecipientCodeResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['RevokeRecipientCodeResult'] = ResolversParentTypes['RevokeRecipientCodeResult']> = {
  status?: Resolver<ResolversTypes['RecipientCodeRevokeStatus'], ParentType, ContextType>;
};

export type Resolvers<ContextType = any> = {
  AcceptInvitationResult?: AcceptInvitationResultResolvers<ContextType>;
  ApiStatus?: ApiStatusResolvers<ContextType>;
  CancelInvitationResult?: CancelInvitationResultResolvers<ContextType>;
  CreateGroupResult?: CreateGroupResultResolvers<ContextType>;
  CreateInvitationFromRecipientCodeResult?: CreateInvitationFromRecipientCodeResultResolvers<ContextType>;
  GroupOverview?: GroupOverviewResolvers<ContextType>;
  GroupPendingInvitation?: GroupPendingInvitationResolvers<ContextType>;
  GroupPendingInvitationList?: GroupPendingInvitationListResolvers<ContextType>;
  IssueRecipientCodeResult?: IssueRecipientCodeResultResolvers<ContextType>;
  Mutation?: MutationResolvers<ContextType>;
  MyGroupList?: MyGroupListResolvers<ContextType>;
  MyGroupSummary?: MyGroupSummaryResolvers<ContextType>;
  MyPendingInvitation?: MyPendingInvitationResolvers<ContextType>;
  MyPendingInvitationList?: MyPendingInvitationListResolvers<ContextType>;
  Query?: QueryResolvers<ContextType>;
  RecipientCodeStatus?: RecipientCodeStatusResolvers<ContextType>;
  RevokeRecipientCodeResult?: RevokeRecipientCodeResultResolvers<ContextType>;
};

