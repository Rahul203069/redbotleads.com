"use client";

import Image from "next/image";
import { BriefcaseBusiness, Check, ChevronRight, Inbox, ListFilter, Search } from "lucide-react";
import { useState } from "react";
import styles from "./landing-lead-preview.module.css";

const sources = {
  Reddit: "/reddit-mark.png",
  X: "/x-mark.svg",
  LinkedIn: "/linkedin-mark.svg",
} as const;

export type Source = keyof typeof sources;
type Filter = "All posts" | Source | "Jobs";

type Example = {
  id: string;
  source: Source;
  context: string;
  title: string;
  body: string;
  reason: string;
  score?: number;
  intent?: string;
};

const posts: Example[] = [
  {
    id: "forwarder",
    source: "LinkedIn",
    context: "Public post",
    title: "Looking for a freight forwarder for regular EU shipments",
    body: "We're looking for a reliable partner who can handle regular shipments from our warehouse in the Netherlands to customers across Europe. Any recommendations would be appreciated.",
    reason: "The author is actively seeking a freight forwarding partner for recurring shipments.",
    score: 92,
    intent: "Seeking a provider",
  },
  {
    id: "shipping",
    source: "Reddit",
    context: "r/smallbusiness",
    title: "Recommendations for managing international shipping?",
    body: "Our business is starting to ship orders overseas. Has anyone found a reliable shipping company that can handle commercial shipments?",
    reason: "The author is asking for recommendations for international commercial shipping.",
    score: 86,
    intent: "Asking for recommendations",
  },
  {
    id: "customs",
    source: "X",
    context: "Public post",
    title: "Need a customs broker who can help with UK imports",
    body: "Need a customs broker who can help with UK imports for a new supplier. Anyone know a reliable one?",
    reason: "A direct request for customs brokerage services closely matches the campaign.",
    score: 81,
    intent: "Seeking assistance",
  },
  {
    id: "rates",
    source: "LinkedIn",
    context: "Public post",
    title: "Requesting air freight quotes for a shipment next week",
    body: "We're arranging an air shipment next week and would appreciate recommendations for a freight partner who can provide rates.",
    reason: "The post describes an upcoming shipment and asks for a freight quote.",
    score: 78,
    intent: "Requesting a quote",
  },
];

const jobs: Example[] = [
  {
    id: "logistics-job",
    source: "LinkedIn",
    context: "Netherlands",
    title: "International Logistics Coordinator",
    body: "A role supporting international freight bookings, supplier coordination and shipment documentation.",
    reason: "Matches the target job title and location.",
  },
  {
    id: "import-job",
    source: "LinkedIn",
    context: "United Kingdom",
    title: "Import Export Specialist",
    body: "A role supporting import and export activities, customs procedures and shipping documentation.",
    reason: "Matches the target job title and location.",
  },
];

const filters: Filter[] = ["All posts", "Reddit", "X", "LinkedIn", "Jobs"];

export function LandingPlatformMark({ source, size = 20 }: { source: Source; size?: number }) {
  return <Image alt="" src={sources[source]} width={size} height={size} unoptimized className="shrink-0 rounded-[4px] object-contain" />;
}

export function LandingLeadPreview() {
  const [filter, setFilter] = useState<Filter>("All posts");
  const [selectedId, setSelectedId] = useState(posts[0].id);
  const visible = filter === "Jobs" ? jobs : filter === "All posts" ? posts : posts.filter(post => post.source === filter);
  const selected = visible.find(item => item.id === selectedId) ?? visible[0];

  function selectFilter(next: Filter) {
    setFilter(next);
    setSelectedId(next === "Jobs" ? jobs[0].id : next === "All posts" ? posts[0].id : posts.find(post => post.source === next)!.id);
  }

  return (
    <figure className={styles.figure}>
      <div className={styles.window}>
        <div className={styles.topbar}>
          <div className={styles.breadcrumb}><span>Workspace</span><ChevronRight size={14} strokeWidth={1.5} aria-hidden /><strong>Freight &amp; logistics</strong></div>
          <span className={styles.demo}><span aria-hidden /> Interactive demo</span>
        </div>
        <div className={styles.body}>
          <aside className={styles.sidebar} aria-label="Demo sources">
            <div className={styles.sideTitle}>Discovery</div>
            <div className={styles.desktopFilters}>
              {filters.map(source => (
                <button key={source} type="button" onClick={() => selectFilter(source)} aria-pressed={filter === source} className={styles.filter}>
                  {source === "All posts" ? <Inbox size={16} strokeWidth={1.5} aria-hidden /> : source === "Jobs" ? <BriefcaseBusiness size={16} strokeWidth={1.5} aria-hidden /> : <LandingPlatformMark source={source} size={16} />}
                  {source === "Jobs" ? "LinkedIn jobs" : source}
                  <span>{source === "All posts" ? posts.length : source === "Jobs" ? jobs.length : posts.filter(post => post.source === source).length}</span>
                </button>
              ))}
            </div>
            <div className={styles.campaignNote}>
              <Search size={16} strokeWidth={1.5} aria-hidden />
              <p>Searching for service requests and hiring signals</p>
            </div>
          </aside>

          <div className={styles.results}>
            <div className={styles.resultsHeader}>
              <div><h2>{filter === "Jobs" ? "Job matches" : "Qualified leads"}</h2><p>{visible.length} sample {filter === "Jobs" ? "jobs" : "posts"}</p></div>
              <span><ListFilter size={16} strokeWidth={1.5} aria-hidden /> {filter === "Jobs" ? "Target match" : "Lead score"}</span>
            </div>
            <div className={styles.mobileFilters} role="group" aria-label="Filter demo results">
              {filters.map(source => <button key={source} type="button" aria-pressed={filter === source} onClick={() => selectFilter(source)}>{source}</button>)}
            </div>
            <div aria-label="Example results">
              {visible.map(item => (
                <button type="button" key={item.id} className={styles.result} onClick={() => setSelectedId(item.id)} aria-pressed={item.id === selected.id}>
                  <div className={styles.resultText}>
                    <span className={styles.source}><LandingPlatformMark source={item.source} size={16} />{item.source}<span aria-hidden> · </span>{item.context}</span>
                    <span className={styles.resultTitle}>{item.title}</span>
                  </div>
                  {item.score != null ? <span className={styles.score}>{item.score}</span> : <Check size={18} strokeWidth={1.5} className={styles.match} aria-label="Target matched" />}
                </button>
              ))}
            </div>
          </div>

          <section className={styles.detail} aria-label="Selected example" aria-live="polite">
            <div className={styles.detailHead}>
              <span className={styles.source}><LandingPlatformMark source={selected.source} size={16} />{selected.source} · {selected.context}</span>

            </div>
            <h3>{selected.title}</h3>
            <p className={styles.original}>{selected.body}</p>
            <div className={styles.analysis}>
              <div className={styles.analysisLabel}>{selected.score == null ? "Target match" : "Lead qualification"}</div>
              {selected.score != null && (
                <div className={styles.scoreBlock}>
                  <div className={styles.scoreNumber}>{selected.score}<span>/100</span></div>
                  <div className={styles.scoreTrack} aria-label={`Illustrative lead score ${selected.score} out of 100`}><span style={{ width: `${selected.score}%` }} /></div>
                </div>
              )}
              <div className={styles.intent}><Check size={16} strokeWidth={1.5} aria-hidden />{selected.intent ?? "Job title and location"}</div>
              <p>{selected.reason}</p>
            </div>
          </section>
        </div>
      </div>
      <figcaption className={styles.caption}>Illustrative campaign with example results and scores. Select a source or a post to explore.</figcaption>
    </figure>
  );
}
