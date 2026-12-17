import assert from "node:assert/strict";
import test from "node:test";

import { SHOPHUNTER_ADMIN_EMAIL } from "./beta-access";
import { buildAccessibleCampaignWhere, canManageCampaign, getCampaignAccessFromRecord } from "./campaign-access";

const portfolio = {
  id: "nuveca",
  name: "Nuveca",
  userId: "cmmme08ty00003ojdfdy0xdv2",
};
const admin = { email: SHOPHUNTER_ADMIN_EMAIL, userId: "shophunter" };
const customer = { email: "customer@example.com", userId: "customer" };

test("platform admins can list and open the original portfolio as admins", () => {
  const where = buildAccessibleCampaignWhere({ ...admin, campaignId: portfolio.id });
  assert.equal(where.id, portfolio.id);
  assert.ok(where.OR?.some((rule) => rule.userId === portfolio.userId));

  const access = getCampaignAccessFromRecord({ ...admin, campaign: portfolio });
  assert.equal(access?.role, "ADMIN");
  assert.equal(canManageCampaign(access), false);
});

test("the portfolio grant does not extend to ordinary users or unrelated campaigns", () => {
  const where = buildAccessibleCampaignWhere(customer);
  assert.ok(where.OR?.every((rule) => rule.userId !== portfolio.userId));
  assert.equal(getCampaignAccessFromRecord({ ...customer, campaign: portfolio }), null);
  assert.equal(getCampaignAccessFromRecord({ ...admin, campaign: { ...portfolio, userId: "unrelated" } }), null);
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
});
