// Supabase applies a response row limit even when the caller does not request a page.
export async function fetchAllRows<T, E>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: E | null }>, pageSize = 500): Promise<{ data: T[]; error: E | null }> {
  const rows: T[] = [];
  for (let from = 0; ;) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) return { data: [], error };
    if (!data?.length) return { data: rows, error: null };
    rows.push(...data);
    // Advance by the actual response size, including API caps smaller than our page size.
    from += data.length;
  }
}
