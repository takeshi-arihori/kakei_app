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
