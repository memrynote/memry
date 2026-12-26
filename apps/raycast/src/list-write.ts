/**
 * One write from a list view: `confirm` first when given, and a refusal runs nothing; then `run`,
 * handed to `apply`, which updates the rows at once and revalidates the list (`useCachedPromise`'s
 * `mutate`).
 */
export async function listWrite<T>(
  run: () => Promise<T>,
  apply: (update: Promise<T>) => Promise<T>,
  confirm?: () => Promise<boolean>,
): Promise<{ ran: false } | { ran: true; value: T }> {
  if (confirm && !(await confirm())) return { ran: false };
  return { ran: true, value: await apply(run()) };
}
