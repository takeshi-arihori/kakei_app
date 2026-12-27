# Group Management GraphQL Presentation

[Group一覧ADR](../../../../../../docs/adr/group-create-and-my-group-list-contract.md) §1・§2の`Mutation.createGroup`と`Query.myGroups`（#312）、[招待の公開契約ADR](../../../../../../docs/adr/recipient-invitation-public-contract.md) §2〜§5・§7の`Mutation.createInvitationFromRecipientCode`・`Query.myPendingInvitations`・`Mutation.acceptInvitation`と`MyGroupSummary.version`（#337）、[Group概要と招待取消のADR](../../../../../../docs/adr/group-overview-and-owner-invitation-cancel-contract.md) §8の`Query.group`・`Mutation.cancelInvitation`（#360）、[手入力支出の公開契約ADR](../../../../../../docs/adr/manual-expense-public-contract.md) §2の`GroupOverview.activeParticipants`（#387）を公開する。SDLは[`schema.graphql`](../../../../schema.graphql)、Operationごとの契約は[Operation catalog](../../../../../../docs/api/graphql-contracts.md)を正本とする。

| Module | 責務 |
| --- | --- |
| `group-management-resolvers.ts` | 共通GraphQLの`AuthenticatedOperation.run`でOperation単位の認証lease内に入り、`actorSubject`だけをCommand／Queryへ渡してUse Caseを呼ぶ。一覧は`pending-invitation-list`、受諾は`invitation-accept`を予約させる。コード入力は`GraphQLContext`の`sessionBound`でcredential handleを専用lease（Use Case）へ渡すだけで、中身を読まない。Use Case未注入なら認証leaseを開かず`SERVICE_UNAVAILABLE`、招待の組（`recipientInvitations`）未注入なら招待の3 fieldをどのleaseも開かずに`SERVICE_UNAVAILABLE`。概要と取消は予約せず、組（`ownerInvitations`）が未注入なら同じく封鎖する |
| `group-graphql-mapping.ts` | `operationId`・`groupId`・`invitationId`の小文字canonical UUIDv4検査と期待版の範囲検査、一覧・Pending一覧・作成・コード入力・受諾・概要・取消の結果のSDL形への写像（写像表にない値、`Int`の範囲外の版・参加者番号・Pending一覧の人数は一覧・概要全体の失敗）。概要の7項目と`version`は`myGroups`の1行と同じ関数で写像する |
| `group-public-error.ts` | 業務Errorから公開Errorへの唯一の写像。作成・一覧は`OPERATION_MISMATCH`だけを公開する。コード入力の型付き拒否（`unavailable-to-actor`・`conflict`・`operation-mismatch`）は`NOT_FOUND`・`CONFLICT`・`OPERATION_MISMATCH`、受諾のApplication Errorは`NOT_FOUND`・`CONFLICT`・`OPERATION_MISMATCH`・`INVALID_INPUT`（`INVALID_EXPECTED_VERSION`）へ写像し、取消も同じ対応にする。概要は`NOT_FOUND`だけを公開する。Pending一覧の失敗とそれ以外は`SERVICE_UNAVAILABLE`へmaskする |

- 本人性・Origin・CSRF・公開Errorの形・no-storeは共通`src/presentation/graphql`が担う。ここでは共有認証・Domainを直接Importしない（[依存表](../../../../../../docs/engineering/backend.md)）。
- 入力検査は本人性とCSRFの後に行う（受諾は予約の後なので、形式不正も予算を消費する）。例外はコード入力で、形式は公開情報なので専用leaseより前に（未認証でも）検査する（ADR §2）。コードの形式はApplicationの組立関数が共有認証の`RecipientCodeSecret`で検査し、ここへ複製しない。違反ではUse Caseを呼ばない。
- 業務Errorは公開Errorとしてlease内で投げる。認証はcommitし、業務値は返さない。業務commit後に認証commitが失敗した場合は共通境界が結果不明として`SERVICE_UNAVAILABLE`を返し、Clientは同じ`operationId`で再送する。
- コード入力の成功本文（内部の保存結果）はApplicationの`readRecipientInvitationCreated`で厳格に読み、`groupId`と`invitationId`だけを返す。形が違う、または`groupId`が入力と違えば`SERVICE_UNAVAILABLE`。
- Use Caseは`createApp`の`groupManagement`へCompositionが注入する。開発Compositionへの注入と実DBでの検証は#314、一覧の実読取Adapterは#310。招待の組の注入とHTTP経由の実PGは#338（開発Compositionだけ。通常mainは未注入）。概要と取消の組の注入とHTTP経由の実PGは#361（同じく開発Compositionだけ）。取消には公開経路専用の`OwnerInvitationCancellationService`を使い、内部Commandの`GroupCommandService.cancelInvitation`を接続しない。

`group-management-graphql.spec.ts`（作成・一覧）と`recipient-invitation-graphql.spec.ts`（コード入力・Pending一覧・受諾）、`owner-invitation-graphql.spec.ts`（概要・取消）は、Fakeの認証能力・招待Rate・Use Caseで`/graphql`入口を通した契約（認証・CSRF・予約の順序・入力形式と検査の位置・写像・公開Error・封鎖・再送の透過）を検証する。Fakeの成功は実DB・実Session・実Rateでの動作の証明ではない。
