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
      }
      hasMore
    }
  }
`;

/** 支出の画面が使う、Groupの状態と現在の参加者（同ADR §2）。Server ComponentがServer間でだけ送るQuery。 */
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
