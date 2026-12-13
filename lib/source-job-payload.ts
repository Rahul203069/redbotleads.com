// Redis may still contain jobs produced before the shared-model rename.
export function normalizeSourceItemJobData<T extends object>(data: T): T {
  const record = data as Record<string, unknown>;
  if (record.sourceItemId && record.redditItemId && record.sourceItemId !== record.redditItemId) {
    throw new Error("Conflicting source item identifiers in queued job.");
  }
  return {
    ...data,
    ...(typeof record.redditItemId === "string" ? { sourceItemId: record.redditItemId } : {}),
    ...(Array.isArray(record.items)
      ? { items: record.items.map((item: object) => normalizeSourceItemJobData(item)) }
      : {}),
  };
}
