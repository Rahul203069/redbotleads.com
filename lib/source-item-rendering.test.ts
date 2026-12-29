import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicCampaignLeadCards } from "../components/campaigns/public-campaign-lead-cards";
import { ReadOnlyLiveLeadFeed } from "../components/live/read-only-live-lead-feed";
import type { CampaignLeadView } from "./campaign-leads";
import type { LiveLeadView } from "./live-leads";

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
  assert.match(markup, /src="\/x-logo-white\.svg"/);
  assert.match(markup, /X \(Twitter\)/);
  assert.doesNotMatch(markup, /r\/null|View on Reddit|reddit-mark\.png/);
});

test("shared lead cards retain Reddit subreddit attribution", () => {
  const redditLead: CampaignLeadView = { ...lead, sourceItem: { ...lead.sourceItem, platform: "REDDIT", subreddit: "saas" } };
  const markup = renderToStaticMarkup(createElement(PublicCampaignLeadCards, { leads: [redditLead] }));
  assert.match(markup, /r\/saas/);
  assert.match(markup, /src="\/reddit-mark\.png"/);
  assert.doesNotMatch(markup, /x-logo-white\.svg/);
});

test("both history layouts show the Twitter logo and open the tweet as an X reply", () => {
  const twitterLead: LiveLeadView = { ...lead, campaign: { id: "campaign", name: "Campaign" }, notes: null };
  for (const appearance of ["default", "daily"] as const) {
    const markup = renderToStaticMarkup(createElement(ReadOnlyLiveLeadFeed, {
      appearance,
      emptyDescription: "",
      emptyTitle: "",
      leads: [twitterLead],
      timeZone: "UTC",
    }));
    assert.match(markup, /src="\/x-logo-white\.svg"/);
    assert.match(markup, /X reply/);
    assert.match(markup, /View on X/);
    assert.match(markup, /Looking for a CRM recommendation/);
    assert.doesNotMatch(markup, /Reddit comment|Reddit post|View on Reddit|reddit-mark\.png/);
  }
});

test("Google Alerts leads identify the original site without Reddit branding", () => {
  const alert: CampaignLeadView = { ...lead, sourceItem: {
    ...lead.sourceItem, platform: "GOOGLE_ALERTS", type: "POST",
    url: "https://www.example.org/topic?id=56", author: null,
  }};
  const markup = renderToStaticMarkup(createElement(PublicCampaignLeadCards, { leads: [alert] }));
  assert.match(markup, /Google Alerts/);
  assert.match(markup, /example.org/);
  assert.match(markup, /href="https:\/\/www.example.org\/topic\?id=56"/);
  assert.doesNotMatch(markup, /reddit-mark|alerts\/feeds/);
});
