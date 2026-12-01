export interface SummaryTx {
  id: number;
  date: string;
  description: string;
  amount: number;
  installment: string | null;
  categoryId: number | null;
  categoryName: string | null;
  categoryType: "expense" | "income" | "transfer" | null;
  paidByUserId: number | null;
  isShared: boolean;
  splitPercent: number;
}

export interface CategoryLine {
  categoryId: number | null;
  category: string;
  total: number; // positive number, absolute value for the line
  count: number;
  items: { id: number; date: string; description: string; amount: number; installment: string | null }[];
}

export interface Settlement {
  userId: number;
  name: string;
  net: number; // positive = should receive, negative = should pay
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Month summary from the month's transactions (reconciled manual rows must already be excluded).
 * - expense categories are netted (refunds reduce them); income categories sum inflows
 * - "transfer" categories (credit card bill payments etc.) are reported apart so nothing is counted twice
 * - uncategorized rows are split by sign
 */
export function buildSummary(txs: SummaryTx[], users: { id: number; name: string }[]) {
  const expenses = new Map<string, CategoryLine>();
  const incomes = new Map<string, CategoryLine>();
  let transfers = 0;
  // also apart, for views of a bank account, where a bill payment is money that left it
  let transfersIn = 0;
  let transfersOut = 0;

  const line = (map: Map<string, CategoryLine>, tx: SummaryTx, name: string) => {
    const key = `${tx.categoryId ?? "none"}:${name}`;
    let entry = map.get(key);
    if (!entry) {
      entry = { categoryId: tx.categoryId, category: name, total: 0, count: 0, items: [] };
      map.set(key, entry);
    }
    return entry;
  };

  for (const tx of txs) {
    const item = {
      id: tx.id,
      date: tx.date,
      description: tx.description,
      amount: tx.amount,
      installment: tx.installment,
    };
    if (tx.categoryType === "transfer") {
      transfers += tx.amount;
      if (tx.amount > 0) transfersIn += tx.amount;
      else transfersOut -= tx.amount;
      continue;
    }
    const asExpense =
      tx.categoryType === "expense" || (tx.categoryType === null && tx.amount < 0);
    if (asExpense) {
      const l = line(expenses, tx, tx.categoryName ?? "Sem categoria");
      l.total += -tx.amount;
      l.count++;
      l.items.push(item);
    } else {
      const l = line(incomes, tx, tx.categoryName ?? "Sem categoria (entradas)");
      l.total += tx.amount;
      l.count++;
      l.items.push(item);
    }
  }

  const finish = (map: Map<string, CategoryLine>) =>
    [...map.values()]
      .map((l) => ({ ...l, total: round(l.total), items: l.items.sort((a, b) => a.date.localeCompare(b.date)) }))
      .sort((a, b) => b.total - a.total);

  const expenseLines = finish(expenses);
  const incomeLines = finish(incomes);
  const expenseTotal = round(expenseLines.reduce((s, l) => s + l.total, 0));
  const incomeTotal = round(incomeLines.reduce((s, l) => s + l.total, 0));

  return {
    income: incomeTotal,
    expense: expenseTotal,
    net: round(incomeTotal - expenseTotal),
    transfers: round(transfers),
    transfersIn: round(transfersIn),
    transfersOut: round(transfersOut),
    expenseByCategory: expenseLines,
    incomeByCategory: incomeLines,
    settlement: buildSettlement(txs, users),
  };
}

/**
 * Shared expenses: the payer owns `splitPercent`% of the amount, everyone else splits the rest equally.
 * net > 0 means the person fronted more than their share and should receive money back.
 */
export function buildSettlement(txs: SummaryTx[], users: { id: number; name: string }[]) {
  const net = new Map<number, number>(users.map((u) => [u.id, 0]));
  let sharedTotal = 0;
  for (const tx of txs) {
    if (!tx.isShared || tx.amount >= 0 || tx.categoryType === "transfer" || tx.paidByUserId === null) continue;
    if (!net.has(tx.paidByUserId)) continue;
    const amount = -tx.amount;
    sharedTotal += amount;
    const others = users.filter((u) => u.id !== tx.paidByUserId);
    if (others.length === 0) continue;
    const othersShare = amount * (1 - tx.splitPercent / 100);
    net.set(tx.paidByUserId, net.get(tx.paidByUserId)! + othersShare);
    for (const other of others) net.set(other.id, net.get(other.id)! - othersShare / others.length);
  }
  return {
    sharedTotal: round(sharedTotal),
    balances: users.map((u) => ({ userId: u.id, name: u.name, net: round(net.get(u.id) ?? 0) })) as Settlement[],
  };
}
