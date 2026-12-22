import assert from "node:assert/strict";
import test from "node:test";

import { BETA_OWNER_EMAILS, SHOPHUNTER_ADMIN_EMAIL, canViewAnalytics, isOwnerEmail } from "./beta-access";
import { buildAccessibleCampaignWhere, buildManageableCampaignWhere, canEditCampaignDescription, canManageCampaign, getCampaignAccessFromRecord } from "./campaign-access";

const portfolio = {
  id: "nuveca",
  name: "Nuveca",
  userId: "cmmme08ty00003ojdfdy0xdv2",
};
const admin = { email: SHOPHUNTER_ADMIN_EMAIL, userId: "shophunter" };
const customer = { email: "customer@example.com", userId: "customer" };

for (const email of BETA_OWNER_EMAILS) test(`platform admin ${email} can list and manage campaigns from any owner`, () => {
  const admin = { email, userId: "signed-in-admin" };
  assert.equal(isOwnerEmail(email), true);
  assert.equal(canViewAnalytics(email), true);
  assert.deepEqual(buildAccessibleCampaignWhere(admin), {});
  for (const campaign of [portfolio, { ...portfolio, id: "another", userId: "another-owner" }]) {
    const where = { id: campaign.id };
    assert.deepEqual(buildAccessibleCampaignWhere({ ...admin, campaignId: campaign.id }), where);
    assert.deepEqual(buildManageableCampaignWhere({ ...admin, campaignId: campaign.id }), where);
    const access = getCampaignAccessFromRecord({ ...admin, campaign });
    assert.equal(access?.role, "ADMIN");
    assert.equal(canManageCampaign(access), true);
    assert.equal(canEditCampaignDescription(access), true);
  }
});

test("ordinary users and missing identities do not get admin permissions", () => {
  assert.deepEqual(buildManageableCampaignWhere({ ...customer, campaignId: portfolio.id }), {
    id: portfolio.id,
    userId: customer.userId,
  });
  assert.deepEqual(buildManageableCampaignWhere({ ...admin, userId: "", campaignId: portfolio.id }), {
    id: portfolio.id,
    userId: "",
  });
  assert.equal(getCampaignAccessFromRecord({ ...customer, campaign: portfolio }), null);
  assert.equal(getCampaignAccessFromRecord({ ...admin, userId: "", campaign: portfolio }), null);
});

test("owner and explicit client assignments still work", () => {
  const owned = getCampaignAccessFromRecord({ campaign: portfolio, userId: portfolio.userId, email: null });
  assert.equal(owned?.role, "OWNER");
  assert.equal(canManageCampaign(owned), true);

  const shared = getCampaignAccessFromRecord({
    ...customer,
    campaign: {
      ...portfolio,
      clientAccesses: [{ normalizedEmail: customer.email, displayName: "Client view" }],
    },
  });
  assert.equal(shared?.role, "CLIENT");
  assert.equal(shared?.displayName, "Client view");
  assert.equal(canManageCampaign(shared), false);
  assert.equal(canEditCampaignDescription(shared), true);
});
