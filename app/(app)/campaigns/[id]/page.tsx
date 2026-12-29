import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { BarChart3, CalendarCheck2, CalendarDays, Clock3, Mail, MessageCircle, PauseCircle } from "lucide-react";

import { DailyLeadsDateFilter } from "@/components/admin/daily-leads-date-filter";
import { CampaignActiveToggle } from "@/components/admin/campaign-active-toggle";
import { CampaignNotificationsToggle } from "@/components/admin/campaign-notifications-toggle";
import { GoogleAlertsDialog } from "@/components/admin/google-alerts-dialog";
import { CampaignSourcePolling } from "@/components/admin/campaign-source-polling";
import { CampaignTwitterScrapingControl } from "@/components/admin/campaign-twitter-scraping-control";
import { CampaignTwitterQueriesDialog } from "@/components/admin/campaign-twitter-queries-dialog";
import { CampaignTwitterRunButton } from "@/components/admin/campaign-twitter-run-button";
import { CampaignTwitterSpend } from "@/components/admin/campaign-twitter-spend";
import { CampaignLinkedinPollingDialog } from "@/components/admin/campaign-linkedin-polling-dialog";
import { CampaignBraveResults } from "@/components/campaigns/campaign-brave-results";
import { getBraveTrial } from "@/lib/brave-trial";
import { CampaignLinkedinJobs } from "@/components/campaigns/campaign-linkedin-jobs";
import { CampaignLinkedinJobTargetsDialog } from "@/components/campaigns/campaign-linkedin-job-targets-dialog";
import { CampaignLinkedinJobRunButton } from "@/components/campaigns/campaign-linkedin-job-run-button";
import { linkedinJobQueriesSchema } from "@/lib/linkedin-query-input";
import { CampaignContentTabs } from "@/components/campaigns/campaign-content-tabs";
import { CampaignDetailLiveSections } from "@/components/campaigns/campaign-detail-live-sections";
import { CampaignLeadFilterLoadingProvider } from "@/components/campaigns/campaign-lead-filter-loading-provider";
import { CampaignPublicViewStats } from "@/components/campaigns/campaign-public-view-stats";
import { CampaignShareDialogButton } from "@/components/campaigns/campaign-share-dialog-button";
import { CampaignClientActivityPageView } from "@/components/campaigns/client-activity-tracker";
import { AdminClassifiedLeadsDialog } from "@/components/campaigns/admin-classified-leads-dialog";
import { CopyPublicCampaignLinkButton } from "@/components/campaigns/copy-public-campaign-link-button";
import { DeleteCampaignDialog } from "@/components/campaigns/delete-campaign-dialog";
import { EditCampaignDialog } from "@/components/campaigns/edit-campaign-dialog";
import { ExportCampaignLeadsButton } from "@/components/campaigns/export-campaign-leads-button";
import { NewCampaignSemanticRunControl } from "@/components/campaigns/new-campaign-semantic-run-control";
import { OutreachAssistantDialog } from "@/components/campaigns/outreach-assistant-dialog";
import { EditCampaignDescriptionDialog } from "@/components/live/edit-campaign-description-dialog";
import { Button } from "@/components/ui/button";
import { auth } from "@/lib/auth";
import { resolveViewerAppMode } from "@/lib/app-mode";
import { getCampaignInitialRssDiagnostics } from "@/actions/campaigns";
import { canViewAnalytics } from "@/lib/beta-access";
import {
  buildAccessibleCampaignWhere,
  canManageCampaign,
  getCampaignAccessFromRecord,
  getCampaignDisplayName,
  normalizeAccessEmail,
} from "@/lib/campaign-access";
import { isCampaignClientTrialExpired } from "@/lib/campaign-client-trial";
import { getCampaignLeadViewsForUser } from "@/lib/campaign-leads";
import { getLiveNotificationHealth } from "@/lib/live-leads";
import { getManualCampaignSemanticState } from "@/lib/manual-campaign-semantic";
import {
  getDailyLeadDateSelection,
  type DailyLeadDateRangeValue,
  type DailyLeadDateSelection,
} from "@/lib/daily-leads-analytics";
import { getNextSemanticScanAt } from "@/lib/daily-semantic-schedule";
import { prisma } from "@/lib/prisma";
import { getPublicShareViewStats } from "@/lib/public-share-analytics";
import { getSaasConfig } from "@/lib/saas-config";
import { getEditableTwitterQueries, isTwitterScrapingConfigured } from "@/lib/twitter-query-input";
import {
  addDaysToDateKey,
  BROWSER_TIME_ZONE_COOKIE,
  formatDateInTimeZone,
  formatDateTimeInTimeZone,
  getDateKeyInTimeZone,
  getDayRangeInTimeZone,
  normalizeTimeZone,
} from "@/lib/time-zone";
import { reconcileCampaignSyncState } from "@/worker/sync-reconcile";

const MIN_VISIBLE_LEAD_SCORE = 40;
const STRONG_LEAD_SCORE = 80;

type SearchParams = {
  date?: string | string[];
  from?: string;
  lead?: string;
  page?: string;
  jobsPage?: string;
  bravePage?: string;
  braveQuery?: string;
  tab?: string;
  range?: string;
  to?: string;
};

export default async function CampaignDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<SearchParams> | SearchParams;
}) {
  const session = await auth();

  if (!session?.user?.id) {
    redirect("/login");
  }

  const isAdminAccount = canViewAnalytics(session.user.email);
  const cookieStore = await cookies();
  const browserTimeZone = normalizeTimeZone(cookieStore.get(BROWSER_TIME_ZONE_COOKIE)?.value);
  const { id } = await params;
  const resolvedSearchParams = await Promise.resolve(searchParams ?? {});
  const todayKey = getDateKeyInTimeZone(new Date(), browserTimeZone);
  const todayRange = getDayRangeInTimeZone(todayKey, browserTimeZone);
  const yesterdayRange = getDayRangeInTimeZone(addDaysToDateKey(todayKey, -1), browserTimeZone);
  const leadDateSelection = getDailyLeadDateSelection(
    resolvedSearchParams.date || resolvedSearchParams.range || resolvedSearchParams.from || resolvedSearchParams.to
      ? resolvedSearchParams
      : { from: todayRange.from.toISOString(), to: todayRange.to.toISOString() },
  );
  const leadDateFilter = {
    date: leadDateSelection.source === "dates" ? leadDateSelection.dateStarts : undefined,
    from: leadDateSelection.source === "dates" || leadDateSelection.source === "all"
      ? undefined
      : leadDateSelection.range.from.toISOString(),
    range: leadDateSelection.source === "all" ? "all" : undefined,
    to: leadDateSelection.source === "dates" || leadDateSelection.source === "all"
      ? undefined
      : leadDateSelection.range.to.toISOString(),
  };
  const leadDateFilterKey = getLeadDateFilterKey(leadDateFilter);
  const selectedPeriodIsToday = isExactDateSelection(leadDateSelection, todayRange);

  const [applicationConfig, campaign] = await Promise.all([
    getSaasConfig(),
    prisma.campaign.findFirst({
      where: buildAccessibleCampaignWhere({
        campaignId: id,
        email: session.user.email,
        userId: session.user.id,
      }),
      include: {
        clientAccesses: {
          where: {
            normalizedEmail: String(session.user.email ?? "").trim().toLowerCase(),
          },
          select: {
            displayName: true,
            normalizedEmail: true,
            createdAt: true,
          },
        },
        semanticQueries: isAdminAccount ? {
          orderBy: { createdAt: "asc" },
          select: { id: true, queryText: true, category: true },
        } : false,
      },
    }),
  ]);

  const viewerAppMode = resolveViewerAppMode(applicationConfig.appMode, isAdminAccount);
  const isLiveTodayView = viewerAppMode === "LIVE" && selectedPeriodIsToday;

  if (!campaign) {
    notFound();
  }

  const access = getCampaignAccessFromRecord({
    campaign,
    email: session.user.email,
    userId: session.user.id,
  });

  if (!access) {
    notFound();
  }

  const displayName = getCampaignDisplayName(campaign, access);
  const canManage = canManageCampaign(access);
  const visitStartedAt = new Date();
  const isLinkedClient = access.role === "CLIENT" && !isAdminAccount;
  const clientAccess = isLinkedClient
    ? campaign.clientAccesses.find((entry) => entry.normalizedEmail === normalizeAccessEmail(session.user.email))
    : null;
  const isTrialExpired = clientAccess
    ? isCampaignClientTrialExpired(clientAccess.createdAt, visitStartedAt)
    : false;
  const brave = canManage ? await getBraveTrial(campaign.id, resolvedSearchParams.tab === "brave") : null;
  const contentTab = brave && resolvedSearchParams.tab === "brave" ? "brave" : resolvedSearchParams.tab === "jobs" && !isTrialExpired ? "jobs" : "posts";
  const showingResults = contentTab !== "posts";

  const syncPromise = reconcileCampaignSyncState(campaign.id);
  const [
    sync, latestSemanticRun, manualSemanticState, initialLeads, initialDiagnostics, publicViewStats,
    initialNotificationHealth, notificationUser, initialLeadViewState, yesterdayStrongLeadCount,
  ] = await Promise.all([
    syncPromise,
    prisma.campaignRun.findFirst({
      where: {
        campaignId: campaign.id,
        trigger: {
          in: ["DAILY_SEMANTIC", "HOURLY_SEMANTIC", "MANUAL_SEMANTIC"],
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {
        queuedAt: true,
        startedAt: true,
        completedAt: true,
        failedAt: true,
      },
    }),
    isAdminAccount
      ? getManualCampaignSemanticState({
          campaignId: campaign.id,
          email: session.user.email,
          userId: session.user.id,
        })
      : Promise.resolve(null),
    showingResults ? Promise.resolve([]) : getCampaignLeadViewsForUser({
      campaignId: campaign.id,
      visibleOnly: true,
      ...(leadDateSelection.source === "dates"
        ? {
            dateRanges: leadDateSelection.ranges,
          }
        : {
            from: leadDateSelection.range.from,
            to: leadDateSelection.range.to,
        }),
      userId: session.user.id,
      email: session.user.email,
    }),
    syncPromise.then(() => getCampaignInitialRssDiagnostics(campaign.id)),
    canManage ? getPublicShareViewStats(campaign.id) : Promise.resolve(null),
    isLiveTodayView && !showingResults
      ? getLiveNotificationHealth({
          campaignId: campaign.id,
          email: session.user.email,
          userId: session.user.id,
        })
      : Promise.resolve(null),
    isLiveTodayView && !showingResults
      ? prisma.user.findUnique({
          where: { id: session.user.id },
          select: {
            telegramConnectedAt: true,
            telegramUsername: true,
          },
        })
      : Promise.resolve(null),
    isLiveTodayView && !showingResults
      ? prisma.campaignLeadViewState.findUnique({
          where: {
            userId_campaignId: {
              campaignId: campaign.id,
              userId: session.user.id,
            },
          },
          select: {
            lastViewedAt: true,
          },
        })
      : Promise.resolve(null),
    isAdminAccount || showingResults
      ? Promise.resolve(undefined)
      : prisma.lead.count({
          where: {
            campaignId: campaign.id,
            score: { gte: STRONG_LEAD_SCORE },
            ai: { isNot: null },
            createdAt: { gte: yesterdayRange.from, lt: yesterdayRange.to },
          },
        }),
  ]);
  const latestSemanticRunAt = getLatestSemanticRunTimestamp(latestSemanticRun);
  const semanticNextSyncAt = getNextSemanticScanAt();
  const shouldWaitForTodaySync = shouldWaitForTodayDailySemanticSync({
    latestSemanticRunAt,
    selection: leadDateSelection,
  });
  const leadEmptyStateMode = campaign.isActive && !isLiveTodayView && shouldWaitForTodaySync
    ? "WAITING"
    : "NO_RESULTS";
  const nextSync = campaign.isActive
    ? formatDateTimeInTimeZone(semanticNextSyncAt, browserTimeZone)
    : "Paused";
  const firstSyncAt = initialDiagnostics?.run.startedAt
    ?? initialDiagnostics?.run.queuedAt
    ?? campaign.createdAt.toISOString();
  const classifiedLeads = initialLeads.filter((lead) => lead.ai !== null && lead.score >= MIN_VISIBLE_LEAD_SCORE);
  const canExportLeads = isAdminAccount || canManage;
  const leadDateLabel = getLeadDateSelectionLabel(leadDateSelection, browserTimeZone);
  const jobTargets = linkedinJobQueriesSchema.safeParse(campaign.linkedin_job_queries).data ?? [];

  return (
    <CampaignLeadFilterLoadingProvider filterKey={leadDateFilterKey}>
      <div className="space-y-5">
        {isLinkedClient ? (
          <CampaignClientActivityPageView campaignId={campaign.id} eventType="CAMPAIGN_DASHBOARD_VIEW" />
        ) : null}
        <section className="rounded-[28px] bg-[#181818] p-6 shadow-[rgba(0,0,0,0.5)_0px_8px_24px] lg:p-8">
        <div className="flex flex-col gap-6">
          {isAdminAccount ? (
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <Link className="w-full sm:w-auto" href="/campaigns">
                <Button
                  className="w-full rounded-full border-none bg-[#1f1f1f] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#ffffff] shadow-[rgb(18,18,18)_0px_1px_0px,rgb(124,124,124)_0px_0px_0px_1px_inset] hover:bg-[#252525] sm:w-auto"
                  variant="secondary"
                >
                  <BackIcon />
                  Back to campaigns
                </Button>
              </Link>
              <div className="grid gap-3 sm:flex sm:flex-wrap sm:items-stretch lg:ml-auto lg:justify-end">
                {manualSemanticState ? (
                  <NewCampaignSemanticRunControl
                    campaignId={campaign.id}
                    hideWhenComplete
                    initialState={manualSemanticState}
                  />
                ) : null}
                <CampaignActiveToggle
                  campaignId={campaign.id}
                  campaignName={displayName}
                  initialIsActive={campaign.isActive}
                  presentation="page"
                />
                <CampaignNotificationsToggle
                  campaignId={campaign.id}
                  campaignName={displayName}
                  initialNotificationsPaused={campaign.notificationsPaused}
                  presentation="page"
                />
                <CampaignSourcePolling campaignId={campaign.id} enabled={{
                  reddit: campaign.rssPollingEnabled,
                  x: campaign.twitter_enabled,
                  "linkedin-posts": campaign.linkedin_posts_enabled,
                  "linkedin-jobs": campaign.linkedin_jobs_enabled,
                }} />
                <GoogleAlertsDialog campaignId={campaign.id} enabled={campaign.google_alerts_enabled} />
                <CampaignTwitterScrapingControl
                  campaignId={campaign.id}
                  campaignName={displayName}
                  initialEnabled={isTwitterScrapingConfigured(campaign)}
                  isActive={campaign.isActive}
                  presentation="page"
                />
                <CampaignTwitterQueriesDialog
                  campaignId={campaign.id}
                  campaignName={displayName}
                  initialQueries={getEditableTwitterQueries(campaign.twitter_queries)}
                />
                <CampaignTwitterRunButton
                  campaignId={campaign.id}
                  configured={isTwitterScrapingConfigured(campaign)}
                  isActive={campaign.isActive}
                />
                <CampaignTwitterSpend
                  campaignId={campaign.id}
                  campaignName={displayName}
                  currentModel={applicationConfig.leadScoringModel}
                  timeZone={browserTimeZone}
                />
                <CampaignLinkedinPollingDialog campaignId={campaign.id} postsEnabled={campaign.linkedin_posts_enabled}
                  postQueries={campaign.linkedin_post_queries} />
                {sync?.status === "COMPLETED" || latestSemanticRun?.completedAt ? (
                  <Link className="w-full sm:w-auto" href={`/campaigns/${campaign.id}/analytics`}>
                    <Button
                      className="w-full rounded-full border-none bg-[#1ed760] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#121212] shadow-[rgba(30,215,96,0.2)_0px_8px_24px] hover:bg-[#3be477] sm:w-auto"
                      variant="secondary"
                    >
                      <BarChart3 className="h-4 w-4" />
                      Analytics
                    </Button>
                  </Link>
                ) : null}
                <Link className="w-full sm:w-auto" href={`/campaigns/${campaign.id}/daily-leads`}>
                  <Button
                    className="w-full rounded-full border-none bg-[#1f1f1f] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#ffffff] shadow-[rgb(18,18,18)_0px_1px_0px,rgb(124,124,124)_0px_0px_0px_1px_inset] hover:bg-[#252525] sm:w-auto"
                    variant="secondary"
                  >
                    <CalendarDays className="h-4 w-4" />
                    Daily leads
                  </Button>
                </Link>
                <CopyPublicCampaignLinkButton campaignId={campaign.id} />
                <CopyPublicCampaignLinkButton campaignId={campaign.id} kind="leads" />
                <OutreachAssistantDialog
                  campaignId={campaign.id}
                  campaignName={displayName}
                  dateFilter={leadDateFilter}
                />
                {canExportLeads ? (
                  <ExportCampaignLeadsButton campaignId={campaign.id} campaignName={displayName} />
                ) : null}
                <AdminClassifiedLeadsDialog
                  key={leadDateFilterKey}
                  campaignId={campaign.id}
                  campaignName={displayName}
                  dateFilter={leadDateFilter}
                  dateLabel={leadDateLabel}
                />
                {canManage ? (
                  <>
                    <EditCampaignDialog
                      campaign={{
                        id: campaign.id,
                        name: campaign.name,
                        leadType: campaign.leadType,
                        description: campaign.description,
                        keywords: campaign.keywords,
                        negativeKeywords: campaign.negativeKeywords,
                        subreddits: campaign.subreddits,
                        recentDays: campaign.recentDays,
                        minScoreToAlert: campaign.minScoreToAlert,
                        isActive: campaign.isActive,
                        semanticSearchScope: campaign.semanticSearchScope,
                        semanticQueries: campaign.semanticQueries,
                      }}
                      isAdminAccount={isAdminAccount}
                      showSemanticQueries
                    />
                    <DeleteCampaignDialog campaignId={campaign.id} campaignName={campaign.name} />
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0 max-w-3xl">
                <h1 className="text-[2rem] font-bold tracking-[-0.04em] text-[#fdfdfd] lg:text-[2.75rem]">
                  {displayName}
                </h1>
                <p className="mt-3 max-w-[60ch] text-[15px] leading-6 text-[#cbcbcb] sm:truncate">
                  {campaign.description || "No campaign description added yet."}
                </p>
                <div className="mt-5 flex flex-wrap gap-2">
                  {!selectedPeriodIsToday ? <ViewingPeriodPill label={leadDateLabel} /> : null}
                  <ScheduledProcessingPill isActive={campaign.isActive} canActivate={isAdminAccount || canManage} />
                  <HeroChip label={`${campaign.subreddits.length} subreddit${campaign.subreddits.length === 1 ? "" : "s"}`} />
                  <TrackedSincePill date={firstSyncAt} timeZone={browserTimeZone} />
                </div>
              </div>
              {!isAdminAccount ? (
                <div className="grid shrink-0 gap-3 sm:flex sm:flex-wrap sm:items-center lg:justify-end">
                  <CampaignShareDialogButton campaignId={campaign.id} />
                  <EditCampaignDescriptionDialog campaignId={campaign.id} description={campaign.description} />
                </div>
              ) : null}
            </div>
            <div className="w-full">
              <DailyLeadsDateFilter
                defaultRange="today"
                enableMultipleDates
                showYesterday={showingResults}
                yesterdayStrongLeadCount={yesterdayStrongLeadCount}
              />
            </div>
          </div>
        </div>
      </section>

      {isLinkedClient && (!campaign.isActive || isTrialExpired) ? (
        <div className="grid gap-3" aria-label="Campaign notices">
          {!campaign.isActive ? (
            <section className="rounded-[22px] border border-[#6b5528] bg-[#2a2114] p-5" aria-labelledby="campaign-paused-notice">
              <div className="flex items-start gap-3">
                <PauseCircle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#ffd66e]" />
                <div>
                  <h2 className="text-[17px] font-bold text-[#fff1c8]" id="campaign-paused-notice">Campaign paused by the owner</h2>
                  <p className="mt-1 text-[13px] leading-6 text-[#e1d0a6]">New campaign scans are paused. You can still review leads found earlier.</p>
                </div>
              </div>
            </section>
          ) : null}
          {isTrialExpired ? (
            <section className="rounded-[22px] border border-white/[0.12] bg-[#1f1f1f] p-5" aria-labelledby="campaign-trial-notice">
              <h2 className="text-[17px] font-bold text-white" id="campaign-trial-notice">Your 7-day free trial has ended</h2>
              <p className="mt-1 text-[13px] leading-6 text-[#cbcbcb]">To arrange continued use, contact the owner on WhatsApp or by email.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <a className="inline-flex min-h-10 items-center gap-2 rounded-full bg-[#1ed760] px-4 text-[11px] font-bold text-[#0d160f] transition-colors hover:bg-[#3be477] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1ed760]/70" href="https://wa.me/917006414367" rel="noopener noreferrer" target="_blank"><MessageCircle aria-hidden="true" className="h-4 w-4" /> WhatsApp +91 70064 14367</a>
                <a className="inline-flex min-h-10 items-center gap-2 rounded-full bg-[#303030] px-4 text-[11px] font-bold text-white transition-colors hover:bg-[#3b3b3b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40" href="mailto:rs3296471t@gmail.com"><Mail aria-hidden="true" className="h-4 w-4" /> rs3296471t@gmail.com</a>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {publicViewStats ? <CampaignPublicViewStats stats={publicViewStats} /> : null}

      <div id="campaign-results" className="space-y-5 scroll-mt-5">
      {!isTrialExpired ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CampaignContentTabs brave={Boolean(brave)} campaignId={campaign.id} tab={contentTab} dateFilter={leadDateFilter} />
          {canManage && contentTab !== "brave" ? (
            <div className="flex flex-wrap items-center gap-2">
              <CampaignLinkedinJobTargetsDialog campaignId={campaign.id} enabled={campaign.linkedin_jobs_enabled}
                targets={jobTargets.map(({ query, location }) => ({ query, location }))} />
              <CampaignLinkedinJobRunButton campaignId={campaign.id} isActive={campaign.isActive}
                configured={campaign.linkedin_jobs_enabled && campaign.enabledPlatforms.includes("LINKEDIN") && jobTargets.length > 0} />
            </div>
          ) : null}
        </div>
      ) : null}
      {contentTab === "brave" && brave ? (
        <CampaignBraveResults trial={brave.data} campaignId={campaign.id} dateFilter={leadDateFilter}
          timeZone={browserTimeZone} dateSelection={leadDateSelection} query={resolvedSearchParams.braveQuery}
          page={Number.parseInt(resolvedSearchParams.bravePage ?? "1", 10) || 1} />
      ) : contentTab === "jobs" ? (
        <CampaignLinkedinJobs campaignId={campaign.id} enabled={campaign.linkedin_jobs_enabled}
          page={Math.max(1, Math.min(10000, Number.parseInt(resolvedSearchParams.jobsPage ?? "1", 10) || 1))} timeZone={browserTimeZone}
          dateSelection={leadDateSelection} dateFilter={leadDateFilter} dateLabel={selectedPeriodIsToday ? "Today" : isExactDateSelection(leadDateSelection, yesterdayRange) ? "Yesterday" : leadDateLabel} />
      ) : <CampaignDetailLiveSections
        campaignId={campaign.id}
        campaignIsActive={campaign.isActive}
        canDeleteLeads={isAdminAccount}
        initialDiagnostics={initialDiagnostics}
        initialLeads={classifiedLeads}
        initialNotificationHealth={initialNotificationHealth}
        initialSync={
          sync
            ? {
                status: sync.status,
                stage: sync.stage,
                message: sync.message,
                lastError: sync.lastError,
                queuedAt: sync.queuedAt?.toISOString() ?? null,
                startedAt: sync.startedAt?.toISOString() ?? null,
                completedAt: sync.completedAt?.toISOString() ?? null,
                failedAt: sync.failedAt?.toISOString() ?? null,
                lastHeartbeat: sync.lastHeartbeat?.toISOString() ?? null,
                statsJson: sync.statsJson as {
                  fetchedPosts?: number;
                  promisingPosts?: number;
                  fetchedComments?: number;
                  matchedItems?: number;
                  createdLeads?: number;
                  embeddedLeads?: number;
                  semanticCheckedLeads?: number;
                  semanticPassedLeads?: number;
                  semanticFilteredLeads?: number;
                  classifiedLeads?: number;
                  durationMs?: number;
                } | null,
                updatedAt: sync.updatedAt.toISOString(),
              }
            : null
        }
        leadEmptyStateMode={leadEmptyStateMode}
        leadDateFilter={leadDateFilter}
        nextSyncLabel={nextSync}
        previousVisitAt={initialLeadViewState?.lastViewedAt.toISOString() ?? null}
        selectedLeadId={String(resolvedSearchParams.lead ?? "").trim() || null}
        semanticLastSyncAt={
          latestSemanticRunAt?.toISOString() ?? null
        }
        semanticNextSyncAt={semanticNextSyncAt.toISOString()}
        selectedPeriodIsToday={selectedPeriodIsToday}
        showInitialRssDiagnostics={isAdminAccount}
        showJsonExport={isAdminAccount}
        showSemanticSort={isAdminAccount}
        selectedPeriodLabel={isLiveTodayView ? "Today" : leadDateLabel}
        trackClientActivity={access.role === "CLIENT" && !isAdminAccount}
        telegramConnectedAt={notificationUser?.telegramConnectedAt?.toISOString() ?? null}
        telegramUsername={notificationUser?.telegramUsername ?? null}
        timeZone={browserTimeZone}
        visitStartedAt={visitStartedAt.toISOString()}
        viewMode={isLiveTodayView ? "LIVE_TODAY" : "DAILY_HISTORY"}
      />}
      </div>
      </div>
    </CampaignLeadFilterLoadingProvider>
  );
}

function getLeadDateFilterKey(filter: {
  date?: string[];
  from?: string;
  range?: string;
  to?: string;
}) {
  return [
    filter.range ?? "",
    filter.from ?? "",
    filter.to ?? "",
    ...(filter.date ?? []),
  ].join("|");
}

function isExactDateSelection(
  selection: DailyLeadDateSelection,
  target: { from: Date; to: Date },
) {
  return selection.source !== "all"
    && selection.ranges.length === 1
    && selection.ranges[0].from.getTime() === target.from.getTime()
    && selection.ranges[0].to.getTime() === target.to.getTime();
}

function getLeadDateSelectionLabel(selection: DailyLeadDateSelection, timeZone: string) {
  if (selection.source === "all") {
    return "All time";
  }

  if (selection.source === "dates") {
    const labels = selection.ranges.map((range) => formatDateInTimeZone(range.from, timeZone));

    if (labels.length === 1) {
      return labels[0];
    }

    if (labels.length <= 3) {
      return labels.join(", ");
    }

    return `${labels.length} selected dates`;
  }

  const fromLabel = formatDateInTimeZone(selection.range.from, timeZone);
  const inclusiveTo = new Date(selection.range.to.getTime() - 1);
  const toLabel = formatDateInTimeZone(inclusiveTo, timeZone);

  return fromLabel === toLabel ? fromLabel : `${fromLabel} – ${toLabel}`;
}

function getLatestSemanticRunTimestamp(run: {
  completedAt: Date | null;
  failedAt: Date | null;
  queuedAt: Date | null;
  startedAt: Date | null;
} | null) {
  return run?.completedAt ?? run?.failedAt ?? run?.startedAt ?? run?.queuedAt ?? null;
}

function shouldWaitForTodayDailySemanticSync({
  latestSemanticRunAt,
  now = new Date(),
  selection,
}: {
  latestSemanticRunAt: Date | null;
  now?: Date;
  selection: DailyLeadDateSelection;
}) {
  if (selection.source === "all" || selection.ranges.length !== 1) {
    return false;
  }

  const selectedRange = selection.ranges[0];

  if (!isSingleDayCurrentRange(selectedRange, now)) {
    return false;
  }

  return !latestSemanticRunAt
    || latestSemanticRunAt < selectedRange.from
    || latestSemanticRunAt >= selectedRange.to;
}

function isSingleDayCurrentRange(range: DailyLeadDateRangeValue, now: Date) {
  const durationMs = range.to.getTime() - range.from.getTime();
  const maxSingleDayMs = 26 * 60 * 60 * 1000;

  return durationMs > 0
    && durationMs <= maxSingleDayMs
    && range.from <= now
    && now < range.to;
}

function HeroChip({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center rounded-full bg-[#121212] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#cbcbcb] shadow-[rgb(18,18,18)_0px_1px_0px,rgb(124,124,124)_0px_0px_0px_1px_inset]">
      {label}
    </span>
  );
}

function ViewingPeriodPill({ label }: { label: string }) {
  return (
    <span
      aria-atomic="true"
      aria-live="polite"
      className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 rounded-full border border-[#1ed760]/20 bg-[#1ed760]/8 px-3 py-1.5 text-[10px] font-semibold text-[#cbcbcb]"
      title={`Viewing historical leads for ${label}.`}
    >
      <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#55e982]" />
      <span className="uppercase tracking-[0.16em] text-[#858585]">Viewing</span>
      <span aria-hidden="true" className="text-[#666]">·</span>
      <span className="min-w-0 break-words font-bold text-[#f3f5f4]">{label}</span>
    </span>
  );
}

function TrackedSincePill({ date, timeZone }: { date: string; timeZone: string }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full bg-[#121212] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#cbcbcb] shadow-[rgb(18,18,18)_0px_1px_0px,rgb(124,124,124)_0px_0px_0px_1px_inset]"
      title={`Campaign has been tracking Reddit leads since ${formatTrackedSinceDate(date, timeZone)}.`}
    >
      <CalendarCheck2 aria-hidden="true" className="h-3.5 w-3.5 text-[#b3b3b3]" />
      Tracked since {formatTrackedSinceDate(date, timeZone)}
    </span>
  );
}

function ScheduledProcessingPill({ isActive, canActivate }: { isActive: boolean; canActivate: boolean }) {
  return (
    <div
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] ${
        isActive
          ? "border-[#1ed760]/25 bg-[#1ed760]/10 text-[#7cf5a3]"
          : "border-[#3f3f46] bg-[#121212] text-[#b3b3b3]"
      }`}
      title={isActive
        ? "Campaign receives semantic filtering every 30 minutes from newly collected Reddit posts."
        : canActivate
          ? "Activate this campaign to include it in 30-minute semantic filtering."
          : "Campaign monitoring is paused by the owner."}
    >
      <Clock3 aria-hidden="true" className="h-3.5 w-3.5" />
      {isActive ? "Every 30 min" : "Paused"}
    </div>
  );
}

function formatTrackedSinceDate(value: string, timeZone: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "campaign start";
  }

  return formatDateInTimeZone(date, timeZone);
}

function BackIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24">
      <path
        d="M15 18 9 12l6-6M10 12h10"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}
