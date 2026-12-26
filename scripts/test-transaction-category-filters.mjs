import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile('src/lib/transactionCategoryFilters.ts', 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
new Function('exports', 'module', compiled)(module.exports, module);
const { categoryBranchIds, transactionFilterCategories, transactionAmountTotals } = module.exports;

const category = (id, parentId = null, changes = {}) => ({ id, name: id, parentId, spaceId: 'home', type: 'expense', sortOrder: 0, isArchived: false, ...changes });
const categories = [
  category('travel'),
  category('taiwan', 'travel'),
  category('hotel', 'taiwan'),
  category('food', 'taiwan', { isArchived: true }),
  category('japan', 'travel'),
  category('groceries'),
  category('sales', null, { type: 'income', spaceId: 'business' }),
  category('salary', null, { type: 'income' }),
  category('shared', null, { spaceId: null }),
];

assert.equal(transactionFilterCategories(categories, null, null).length, categories.length, 'All types and All Spaces make every category available');
const home = transactionFilterCategories(categories, 'home', null);
assert(home.some((item) => item.id === 'salary'), 'All types includes income categories without choosing a transaction type');
assert(home.some((item) => item.id === 'shared'), 'Shared categories remain available in a specific Space');
assert(home.some((item) => item.id === 'food'), 'Archived categories remain available for historical transactions');
assert(!home.some((item) => item.id === 'sales'), 'Categories from another Space are excluded');
assert.deepEqual(transactionFilterCategories(categories, 'business', 'income').map((item) => item.id), ['sales']);
assert(transactionFilterCategories(categories, 'home', 'expense').every((item) => item.type === 'expense'));
assert(transactionFilterCategories(categories, 'home', 'refund').every((item) => item.type === 'expense'), 'Refunds use expense categories');

const transactions = [
  ['parent', 'travel'], ['trip', 'taiwan'], ['stay', 'hotel'], ['meal', 'food'],
  ['other-trip', 'japan'], ['groceries', 'groceries'], ['uncategorized', null],
].map(([id, categoryId]) => ({ id, categoryId }));
const matches = (id) => {
  const ids = categoryBranchIds(home, id);
  return transactions.filter((item) => item.categoryId && ids.has(item.categoryId)).map((item) => item.id);
};
assert.deepEqual(matches('travel'), ['parent', 'trip', 'stay', 'meal', 'other-trip'], 'A parent includes direct and all nested transactions');
assert.deepEqual(matches('taiwan'), ['trip', 'stay', 'meal'], 'A subcategory includes descendants and excludes sibling branches');
assert.deepEqual(matches('hotel'), ['stay'], 'A leaf subcategory narrows to exactly its transactions');
assert.deepEqual(matches('groceries'), ['groceries'], 'Categories without subcategories still work');
assert.deepEqual([...categoryBranchIds([category('a', 'b'), category('b', 'a')], 'a')].sort(), ['a', 'b'], 'Malformed cycles terminate safely');

assert.deepEqual(transactionAmountTotals([]), [{ currency: 'PHP', amount: 0 }], 'An empty result displays a zero total');
assert.deepEqual(transactionAmountTotals([{ amount: 0.1, currency: 'PHP' }, { amount: 0.2, currency: 'PHP' }]), [{ currency: 'PHP', amount: 0.3 }], 'Totals retain cent precision');
assert.deepEqual(transactionAmountTotals([{ amount: 200, currency: 'PHP' }, { amount: 10, currency: 'USD' }, { amount: 300, currency: 'PHP' }]), [{ currency: 'PHP', amount: 500 }, { currency: 'USD', amount: 10 }], 'Different currencies are totalled separately');

const pagesSource = await readFile('src/lib/fetchAllRows.ts', 'utf8');
const pagesCompiled = ts.transpileModule(pagesSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const pagesModule = { exports: {} };
new Function('exports', 'module', pagesCompiled)(pagesModule.exports, pagesModule);
const { fetchAllRows } = pagesModule.exports;
const allRecords = Array.from({ length: 1257 }, (_, index) => ({ id: index, categoryId: index % 2 ? 'hotel' : 'groceries', currency: 'PHP', amount: 1.25 }));
const requests = [];
const all = await fetchAllRows(async (from, to) => {
  requests.push([from, to]);
  return { data: allRecords.slice(from, to + 1), error: null };
});
assert.equal(all.data.length, 1257, 'Loading is not truncated by the API default row limit');
assert.deepEqual(requests, [[0, 499], [500, 999], [1000, 1499], [1257, 1756]]);
const capped = await fetchAllRows(async (from, to) => ({ data: allRecords.slice(from, Math.min(to + 1, from + 113)), error: null }));
assert.deepEqual(capped.data, allRecords, 'A server cap smaller than the requested page size must not truncate records');
const travelIds = categoryBranchIds(home, 'travel');
const allMatching = all.data.filter((item) => travelIds.has(item.categoryId));
assert.deepEqual(transactionAmountTotals(allMatching), [{ currency: 'PHP', amount: 785 }], 'The total includes matching transactions across every fetched page');
assert.deepEqual(transactionAmountTotals(all.data), [{ currency: 'PHP', amount: 1571.25 }], 'Clearing a filter recalculates the full total');
const pageError = { message: 'Page failed' };
const failed = await fetchAllRows(async (from, to) => from ? { data: null, error: pageError } : { data: allRecords.slice(from, to + 1), error: null });
assert.equal(failed.error, pageError);
assert.deepEqual(failed.data, [], 'A later-page failure does not silently expose a partial total');
assert.deepEqual(await fetchAllRows(async () => ({ data: [], error: null })), { data: [], error: null });

console.log('transaction filters: category branches, type and Space scope, historical categories, currency totals, and full pagination passed');
