import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicCampaignLeadCards } from "../components/campaigns/public-campaign-lead-cards";
import type { CampaignLeadView } from "./campaign-leads";

const lead: CampaignLeadView = {
  id: "lead", score: 85, label: "HIGH", status: "NEW",
  createdAt: "2026-12-13T00:00:00.000Z", semanticScore: 0.8, ai: null,
  sourceItem: {
    platform: "X", author: "buyer", subreddit: null, type: "COMMENT",
    title: null, description: null, body: "Looking for a CRM recommendation",
    url: "https://x.com/buyer/status/2082577277246972301", createdUtc: "2026-12-13T00:00:00.000Z",
  },
};

test("shared lead cards render X replies without a Reddit label", () => {
  const markup = renderToStaticMarkup(createElement(PublicCampaignLeadCards, { leads: [lead] }));
  assert.match(markup, /@buyer/);
  assert.match(markup, /Looking for a CRM recommendation/);
  assert.match(markup, /https:\/\/x.com\/buyer\/status\/2082577277246972301/);
  assert.doesNotMatch(markup, /r\/null|View on Reddit/);
});

test("shared lead cards retain Reddit subreddit attribution", () => {
  const redditLead: CampaignLeadView = { ...lead, sourceItem: { ...lead.sourceItem, platform: "REDDIT", subreddit: "saas" } };
  const markup = renderToStaticMarkup(createElement(PublicCampaignLeadCards, { leads: [redditLead] }));
  assert.match(markup, /r\/saas/);
});
