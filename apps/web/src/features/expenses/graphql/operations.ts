/** Groupの支出一覧（ADR `manual-expense-public-contract` §4）。Server ComponentがServer間でだけ送るQuery。 */
export const GROUP_EXPENSES_DOCUMENT = /* GraphQL */ `
  query GroupExpenses($groupId: ID!, $after: ID) {
    groupExpenses(groupId: $groupId, after: $after) {
      items {
        expenseId
        occurredOn
        registeredAt
        amount
        description
        payer {
          participantId
          joinOrder
        }
        allocations {
          participant {
            participantId
            joinOrder
          }
          percentage
          burden
        }
        status
        isCorrected
      }
      hasMore
    }
  }
`;

/** 支出1件の内容と変更の履歴（ADR `manual-expense-correction-and-cancellation` §6）。Server ComponentがServer間で送り、訂正の画面だけはBrowserからも送るQuery。 */
export const GROUP_EXPENSE_DOCUMENT = /* GraphQL */ `
  query GroupExpense($groupId: ID!, $expenseId: ID!) {
    groupExpense(groupId: $groupId, expenseId: $expenseId) {
      expense {
        expenseId
        occurredOn
        registeredAt
        amount
        description
        payer {
          participantId
          joinOrder
        }
        allocations {
          participant {
            participantId
            joinOrder
          }
          percentage
          burden
        }
        status
        isCorrected
      }
      version
      viewerCanCorrect
      viewerCanCancel
      revisions {
        version
        kind
        at
        actor {
          participantId
          joinOrder
        }
        reason
        occurredOn
        amount
        description
        payer {
          participantId
          joinOrder
        }
        allocations {
          participant {
            participantId
            joinOrder
          }
          percentage
          burden
        }
      }
    }
  }
`;

/** 支出の画面が使う、Groupの状態と現在の参加者（ADR `manual-expense-public-contract` §2）。Server ComponentがServer間で送り、登録と訂正の画面だけはBrowserからも送るQuery。 */
export const EXPENSE_GROUP_DOCUMENT = /* GraphQL */ `
  query ExpenseGroup($groupId: ID!) {
    group(groupId: $groupId) {
      lifecycle
      activeParticipants {
        participantId
        joinOrder
        isMe
        isOwner
      }
    }
  }
`;

/** 手入力支出の登録（同ADR §4）。Browserから同一Origin`/graphql`へ送るMutation。 */
export const REGISTER_EXPENSE_DOCUMENT = /* GraphQL */ `
  mutation RegisterExpense($input: RegisterExpenseInput!) {
    registerExpense(input: $input) {
      expenseId
    }
  }
`;

/** 支出の取消（ADR `manual-expense-correction-and-cancellation` §6）。Browserから同一Origin`/graphql`へ送るMutation。 */
export const CANCEL_EXPENSE_DOCUMENT = /* GraphQL */ `
  mutation CancelExpense($input: CancelExpenseInput!) {
    cancelExpense(input: $input) {
      expenseId
    }
  }
`;

/** 支出の訂正（同ADR §6）。Browserから同一Origin`/graphql`へ送るMutation。 */
export const CORRECT_EXPENSE_DOCUMENT = /* GraphQL */ `
  mutation CorrectExpense($input: CorrectExpenseInput!) {
    correctExpense(input: $input) {
      expenseId
    }
  }
`;
