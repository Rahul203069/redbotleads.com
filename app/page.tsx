import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDownRight, ArrowRight, Bell, BriefcaseBusiness, Check, Menu, MessageSquareText, ScanSearch } from "lucide-react";

import { BrandLogo } from "@/components/app/brand-logo";
import { LandingLeadPreview, LandingPlatformMark } from "@/components/landing-lead-preview";
import styles from "./landing-page.module.css";

export const metadata: Metadata = {
  title: "Social lead discovery across Reddit, X and LinkedIn | Redleadsai",
  description: "Find buyer intent in public conversations on Reddit, X and LinkedIn. Qualify leads with AI and discover LinkedIn job listings by title and location.",
};

const platforms = [
  { source: "Reddit", title: "Community questions", copy: "Find people asking for advice, comparing tools and recommending service providers in relevant communities." },
  { source: "X", title: "Public requests", copy: "Monitor public conversations for specific problems, requests and recommendations using Boolean searches." },
  { source: "LinkedIn", title: "Professional buying signals", copy: "Find posts where businesses are seeking partners or services, and track companies hiring for your target roles." },
] as const;

const steps = [
  { icon: ScanSearch, title: "Define your market", copy: "Set up a campaign with your offering, topics and search queries. Choose relevant sources and job targets." },
  { icon: MessageSquareText, title: "Find the intent", copy: "Review posts matched to your campaign through semantic search and AI qualification. See a score, context and the original post." },
  { icon: Bell, title: "Act on the opportunity", copy: "Review your qualified leads and follow up with useful advice. Connect Telegram to receive new qualifying opportunities." },
];

export default function HomePage() {
  return (
    <div className={styles.page}>
      <a href="#main" className={styles.skip}>Skip to content</a>
      <header className={styles.header}>
        <nav className={styles.nav} aria-label="Main navigation">
          <Link href="/" className={styles.brand}><BrandLogo showMark className="text-xl font-medium" /></Link>
          <div className={styles.navLinks}>
            <a href="#sources">Sources</a>
            <a href="#features">Features</a>
            <a href="#how-it-works">How it works</a>
          </div>
          <div className={styles.navActions}>
            <Link className={styles.signIn} href="/login">Sign in</Link>
            <Link className={styles.navButton} href="/signup">Get started <ArrowRight size={16} strokeWidth={1.5} aria-hidden /></Link>
            <details className={styles.mobileMenu}>
              <summary aria-label="Open navigation"><Menu size={18} strokeWidth={1.5} aria-hidden /></summary>
              <div><a href="#sources">Sources</a><a href="#features">Features</a><a href="#how-it-works">How it works</a><Link href="/login">Sign in</Link></div>
            </details>
          </div>
        </nav>
      </header>

      <main id="main">
        <section className={styles.hero}>
          <div className={styles.heroIntro}>
            <div>
              <div className={styles.eyebrow}><span aria-hidden /> Social lead discovery</div>
              <h1>Find buyers while<br className={styles.desktopBreak} /> they&rsquo;re asking</h1>
            </div>
            <div className={styles.heroAside}>
              <p>Discover people looking for your product or service on Reddit, X and LinkedIn. Find the posts that matter, qualify buying intent and uncover hiring signals.</p>
              <div className={styles.heroActions}>
                <Link href="/signup" className={styles.primary}>Create workspace <ArrowRight size={18} strokeWidth={1.5} aria-hidden /></Link>
                <a href="#preview" className={styles.secondary}>Explore the product <ArrowDownRight size={18} strokeWidth={1.5} aria-hidden /></a>
              </div>
            </div>
          </div>
          <div id="preview" className={styles.preview}>
            <div className={styles.previewBar}>
              <span>Discover leads across</span>
              <div>{platforms.map(({ source }) => <span key={source}><LandingPlatformMark source={source} size={18} />{source}</span>)}</div>
            </div>
            <LandingLeadPreview />
          </div>
        </section>

        <section id="sources" className={styles.sourceSection}>
          <div className={styles.container}>
            <div className={styles.sectionIntro}>
              <h2>Where your buyers talk</h2>
              <p>Three sources of public conversations, one place to find opportunities relevant to your business.</p>
            </div>
            <div className={styles.platforms}>
              {platforms.map(({ source, title, copy }) => (
                <article key={source} className={styles.platform}>
                  <div className={styles.platformName}><LandingPlatformMark source={source} size={24} /><span>{source}</span></div>
                  <h3>{title}</h3>
                  <p>{copy}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="features" className={styles.featureSection}>
          <div className={styles.container}>
            <div className={styles.featureLead}>
              <div className={styles.featureCopy}>
                <div className={styles.eyebrow}><span aria-hidden /> Lead qualification</div>
                <h2>Understand why a post is worth your time</h2>
                <p>Redleadsai compares posts with your campaign’s focus and uses AI to identify buying intent. See the reasoning behind the lead score before you reach out.</p>
                <ul className={styles.checks}>
                  <li><Check size={18} strokeWidth={1.5} /> Semantic relevance matching</li>
                  <li><Check size={18} strokeWidth={1.5} /> AI lead classification</li>
                  <li><Check size={18} strokeWidth={1.5} /> Original source and context</li>
                </ul>
              </div>
              <div className={styles.qualificationVisual} aria-label="Illustrative lead qualification">
                <div className={styles.quoteHeader}><LandingPlatformMark source="LinkedIn" size={20} /> LinkedIn post <span>Illustrative example</span></div>
                <blockquote>“Looking for a freight forwarder who can handle regular EU shipments. Any recommendations?”</blockquote>
                <div className={styles.qualSteps}>
                  <div><span className={styles.stepDot}><Check size={14} strokeWidth={1.5} /></span><div><strong>Relevant to campaign</strong><p>International freight forwarding</p></div></div>
                  <div><span className={styles.stepDot}><Check size={14} strokeWidth={1.5} /></span><div><strong>Buying intent identified</strong><p>Actively requesting a service provider</p></div></div>
                  <div className={styles.qualified}><span className={styles.stepDot}><Check size={14} strokeWidth={1.5} /></span><div><strong>Qualified lead</strong><p>Review the conversation and follow up</p></div><span className={styles.qualScore}>92<small>/100</small></span></div>
                </div>
              </div>
            </div>

            <div className={styles.jobsFeature}>
              <div className={styles.jobsVisual} aria-label="Illustrative LinkedIn job feed">
                <div className={styles.jobsTop}><LandingPlatformMark source="LinkedIn" size={24} /><div><strong>Targeted job openings</strong><small>Example campaign</small></div><BriefcaseBusiness size={20} strokeWidth={1.5} /></div>
                <div className={styles.targetRow}><span>Target titles</span><strong>Logistics &amp; import/export</strong></div>
                <div className={styles.targetRow}><span>Locations</span><strong>Netherlands, United Kingdom</strong></div>
                <div className={styles.jobList}>
                  <div><div><strong>International Logistics Coordinator</strong><p>Netherlands</p></div><Check size={18} strokeWidth={1.5} /></div>
                  <div><div><strong>Import Export Specialist</strong><p>United Kingdom</p></div><Check size={18} strokeWidth={1.5} /></div>
                </div>
                <div className={styles.sampleNote}>Example job matches</div>
              </div>
              <div className={styles.featureCopy}>
                <div className={styles.eyebrow}><LandingPlatformMark source="LinkedIn" size={18} /> LinkedIn jobs</div>
                <h2>Find companies hiring for the problems you solve</h2>
                <p>Job openings can reveal business needs. Monitor LinkedIn jobs by specific titles and locations and review the matches in a separate campaign feed.</p>
                <ul className={styles.checks}>
                  <li><Check size={18} strokeWidth={1.5} /> Custom job titles and locations</li>
                  <li><Check size={18} strokeWidth={1.5} /> Separate LinkedIn jobs feed</li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section id="how-it-works" className={styles.workflow}>
          <div className={styles.container}>
            <div className={styles.sectionIntro}><h2>From discovery to dialogue</h2><p>Give every campaign a clear focus, review meaningful results and connect with people at the right moment.</p></div>
            <ol className={styles.steps}>
              {steps.map((step, index) => (
                <li key={step.title} className={styles.workflowStep}>
                  <div><span className={styles.stepNumber}>{String(index + 1).padStart(2, "0")}</span><step.icon strokeWidth={1.5} size={20} aria-hidden /></div>
                  <h3>{step.title}</h3><p>{step.copy}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className={styles.cta}>
          <div className={styles.container}>
            <div className={styles.ctaInner}>
              <div><h2>Be part of the conversation</h2><p>Start discovering leads where your customers are already asking for help.</p></div>
              <Link href="/signup" className={styles.primary}>Create workspace <ArrowRight size={18} strokeWidth={1.5} aria-hidden /></Link>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={styles.container}>
          <Link href="/" className={styles.brand}><BrandLogo showMark className="text-lg font-medium" /></Link>
          <div><a href="#sources">Sources</a><a href="#features">Features</a><Link href="/login">Sign in</Link></div>
          <p>© {new Date().getFullYear()} Redleadsai. Platform marks belong to their respective owners.</p>
        </div>
      </footer>
    </div>
  );
}
