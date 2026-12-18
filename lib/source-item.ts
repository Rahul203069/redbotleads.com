export type SourcePlatform = "REDDIT" | "X";

export type SourceItemContext = {
  platform: SourcePlatform;
  subreddit: string | null;
  author?: string | null;
};

export function sourcePlatformName(platform: SourcePlatform): string {
  return platform === "X" ? "X" : "Reddit";
}

export function formatSourceItemKind(platform: SourcePlatform, type: "POST" | "COMMENT") {
  const kind = type === "COMMENT" ? (platform === "X" ? "reply" : "comment") : "post";
  return `${sourcePlatformName(platform)} ${kind}`;
}

export function formatSourceLocation(item: SourceItemContext): string {
  if (item.platform === "X") {
    return item.author ? `@${item.author.replace(/^@/, "")}` : "X";
  }
  return item.subreddit ? `r/${item.subreddit}` : "Reddit";
}

export function requireRedditSubreddit(item: SourceItemContext): string {
  if (item.platform !== "REDDIT" || !item.subreddit?.trim()) {
    throw new Error("A Reddit item with a subreddit is required.");
  }
  return item.subreddit;
}
