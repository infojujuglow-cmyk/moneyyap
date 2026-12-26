import type { Category, Space, Transaction, TransactionType } from '@/types/finance';

export function transactionCategoryOptions(categories: Category[], spaces: Pick<Space, 'id' | 'name'>[]): { value: string; label: string; group: string }[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  return categories.map((category) => {
    const path: string[] = [];
    const seen = new Set<string>();
    let current: Category | undefined = category;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      path.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    const spaceName = spaces.find((space) => space.id === category.spaceId)?.name ?? 'Shared';
    return { value: category.id, label: `${path.join(' / ')}${category.isArchived ? ' (archived)' : ''}`, group: `${spaceName} · ${category.type === 'income' ? 'Income' : 'Expense'}` };
  }).sort((left, right) => left.group.localeCompare(right.group) || left.label.localeCompare(right.label));
}

export function transactionFilterCategories(categories: Category[], spaceId: string | null, type: TransactionType | null): Category[] {
  const categoryType = type === 'income' ? 'income' : type === 'expense' || type === 'refund' ? 'expense' : null;
  // Archived categories remain useful when filtering historical transactions.
  return categories.filter((category) => (!spaceId || !category.spaceId || category.spaceId === spaceId) && (!categoryType || category.type === categoryType))
    .sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name));
}

export function categoryBranchIds(categories: Category[], categoryId: string): Set<string> {
  const ids = new Set([categoryId]);
  const children = new Map<string, string[]>();
  categories.forEach((category) => {
    if (category.parentId) children.set(category.parentId, [...(children.get(category.parentId) ?? []), category.id]);
  });
  const pending = [categoryId];
  while (pending.length) {
    const id = pending.pop()!;
    for (const childId of children.get(id) ?? []) {
      if (ids.has(childId)) continue;
      ids.add(childId);
      pending.push(childId);
    }
  }
  return ids;
}

export function transactionAmountTotals(transactions: Pick<Transaction, 'amount' | 'currency'>[]): { currency: string; amount: number }[] {
  const totals = new Map<string, number>();
  transactions.forEach(({ currency, amount }) => {
    totals.set(currency, (totals.get(currency) ?? 0) + Math.round(amount * 100));
  });
  if (!totals.size) totals.set('PHP', 0);
  return [...totals].sort(([left], [right]) => left.localeCompare(right)).map(([currency, cents]) => ({ currency, amount: cents / 100 }));
}
