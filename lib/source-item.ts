export type SourcePlatform = "REDDIT" | "X" | "LINKEDIN";

export type SourceItemContext = {
  platform: SourcePlatform;
  subreddit: string | null;
  author?: string | null;
};

export function sourcePlatformName(platform: SourcePlatform): string {
  if (platform === "LINKEDIN") return "LinkedIn";
  return platform === "X" ? "X" : "Reddit";
}

export function formatSourceItemKind(platform: SourcePlatform, type: "POST" | "COMMENT" | "JOB") {
  const kind = type === "JOB" ? "job" : type === "COMMENT" ? (platform === "X" ? "reply" : "comment") : "post";
  return `${sourcePlatformName(platform)} ${kind}`;
}

export function formatSourceLocation(item: SourceItemContext): string {
  if (item.platform === "X") {
    return item.author ? `@${item.author.replace(/^@/, "")}` : "X";
  }
  if (item.platform === "LINKEDIN") return item.author || "LinkedIn";
  return item.subreddit ? `r/${item.subreddit}` : "Reddit";
}

export function requireRedditSubreddit(item: SourceItemContext): string {
  if (item.platform !== "REDDIT" || !item.subreddit?.trim()) {
    throw new Error("A Reddit item with a subreddit is required.");
  }
  return item.subreddit;
}
