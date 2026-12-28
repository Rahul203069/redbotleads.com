import "dotenv/config";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { prisma } from "../lib/prisma";
import { importFeeds, requestFeed } from "../lib/google-feed";
async function main() {
  const { values: v } = parseArgs({
    args: process.argv.slice(3),
    options: {
      file: { type: "string" },
      "campaign-id": { type: "string" },
      "owner-id": { type: "string" },
      label: { type: "string" },
      "feed-id": { type: "string" },
      "policy-file": { type: "string" },
      "dry-run": { type: "boolean" },
      "override-active": { type: "boolean" },
    },
  });
  const id = v["campaign-id"],
    owner = v["owner-id"];
  if (!id || !owner) throw Error();
  if (process.argv[2] === "check-feed" && v["feed-id"]) {
    const f = await prisma.googleAlertFeed.findFirstOrThrow({
      where: { id: v["feed-id"], campaignId: id, campaign: { userId: owner } },
    });
    const r = await requestFeed({ ...f, etag: null, modified: null });
    console.log({
      status: r.status,
      parsed: !!r.items,
      entries: r.items?.length,
    });
  } else if (process.argv[2] === "import" && v.file && v.label) {
    const policy = v["policy-file"]
      ? (await readFile(v["policy-file"], "utf8")).trim()
      : undefined;
    console.log(
      await importFeeds(prisma, JSON.parse(await readFile(v.file, "utf8")), {
        owner,
        id,
        label: v.label,
        policy,
        dry: v["dry-run"],
        override: v["override-active"],
      }),
    );
  } else throw Error();
}
main()
  .catch((e) => {
    console.error(
      /^Invalid input at [\w., ]+$/.test(e.message)
        ? e.message
        : "Google Alerts command failed. Check input, ownership and credentials.",
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
