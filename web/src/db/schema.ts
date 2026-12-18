import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,

  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/** Licence and attribution of a logo taken from Wikimedia Commons (data/logos.json). */
export type LogoCredit = {
  commonsFile: string;
  filePage: string;
  license: "public_domain" | "cc0" | "cc-by" | "cc-by-sa";
  licenseShort: string;
  licenseUrl: string | null;
  pdKind: string | null;
  artist: string | null;
  credit: string | null;
  attribution: string;
  attributionRequired: boolean;
  wikidataItem: string;
  wikidataKind: "athletic_program" | "football_team" | "institution";
};

export const orgKind = pgEnum("org_kind", ["college", "high_school", "pro", "other"]);
export const roleGroup = pgEnum("role_group", [
  "head_coach",
  "coordinator",
  "position_coach",
  "ga_analyst",
  "support",
  "player",
  "other",
  // athletics administration (athletic director, deputy AD, football sport administrator): pipeline/ad_merge.py
  "administration",
]);
export const unit = pgEnum("unit", ["offense", "defense", "special_teams", "staff"]);
export const bioQuality = pgEnum("bio_quality", ["none", "thin", "full"]);
export const edgeKind = pgEnum("edge_kind", ["worked_under", "worked_alongside"]);
export const userKind = pgEnum("user_kind", ["coach", "employer", "admin"]);
export const jobSource = pgEnum("job_source", ["sample", "native", "aggregated"]);
export const pipelineStage = pgEnum("pipeline_stage", ["sourced", "contacted", "interview", "offer"]);
export const audience = pgEnum("audience", ["search_firms", "selected_programs", "all_except_current"]);

/** A program (college team) or any other employer that appears in a career. */
export const organizations = pgTable(
  "organizations",
  {
    id: text("id").primaryKey(), // "ncaa-<orgId>" for registry programs, "org-<slug>" otherwise
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    shortName: text("short_name").notNull(),
    nickname: text("nickname"),
    kind: orgKind("kind").notNull().default("other"),
    level: text("level"), // "NCAA D-III", "NCAA D-I FBS", "high school", "pro/semi-pro" ...
    conference: text("conference"),
    conferenceAbbr: text("conference_abbr"),
    city: text("city"),
    state: text("state"),
    athleticsUrl: text("athletics_url"),
    // The program's logo (data/logos.json): "/logos/<id>.svg|webp" in web/public, from the school's own
    // athletics site (pipeline/logos.py) or, filling the gaps, a freely licensed file on Wikimedia Commons
    // (pipeline/logos_commons.py); "dark" when it is a white mark that needs a dark tile. A logo uploaded
    // by the program's own account (program_logos, not demo-scoped) replaces it: "/api/program-logo/<id>".
    logoUrl: text("logo_url"),
    logoTile: text("logo_tile"),
    /** Where logo_url comes from: "school_site" | "wikimedia_commons" | "user_upload". */
    logoSource: text("logo_source"),
    /** Licence and attribution for a Wikimedia Commons logo (shown on /credits). */
    logoCredit: jsonb("logo_credit").$type<LogoCredit>(),
    ncaaOrgId: integer("ncaa_org_id"),
    inRegistry: boolean("in_registry").notNull().default(false), // has a full program page
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("organizations_slug_idx").on(t.slug), index("organizations_registry_idx").on(t.inRegistry)],
);

/**
 * People: coaches and athletics administrators. current_org_id is the program whose football staff lists the
 * person now. An athletic director who is not on a football staff has it null; the school is in program_admins,
 * so coach-centred lists (staff pages, feed, candidates) never mix administrators in by accident.
 */
export const people = pgTable(
  "people",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    fullName: text("full_name").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    currentOrgId: text("current_org_id").references(() => organizations.id),
    currentTitle: text("current_title"),
    roleGroup: roleGroup("role_group"),
    unit: unit("unit"),
    almaMater: text("alma_mater"),
    hometown: text("hometown"),
    about: text("about"), // written by the coach after claiming; never generated
    bioExcerpt: text("bio_excerpt"), // short verbatim quote from the source bio, shown with attribution
    bioQuality: bioQuality("bio_quality"),
    sourceUrl: text("source_url"),
    claimed: boolean("claimed").notNull().default(false),
    claimedAt: timestamp("claimed_at"),
    isDemo: boolean("is_demo").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("people_slug_idx").on(t.slug),
    index("people_current_org_idx").on(t.currentOrgId),
    index("people_name_search_idx").using("gin", sql`to_tsvector('simple', ${t.fullName})`),
  ],
);

/** One stint: a person in one role at one organization over a span of seasons. */
export const tenures = pgTable(
  "tenures",
  {
    id: serial("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organizations.id),
    role: text("role").notNull(),
    roleGroup: roleGroup("role_group").notNull().default("other"),
    unit: unit("unit"),
    sport: text("sport").notNull().default("football"), // non-football stints are kept but never form tree edges
    startYear: integer("start_year"), // fall season year
    endYear: integer("end_year"), // null = current or unknown
    isCurrent: boolean("is_current").notNull().default(false),
    asPlayer: boolean("as_player").notNull().default(false),
    yearsExplicit: boolean("years_explicit").notNull().default(false),
    evidence: text("evidence"),
    sourceUrl: text("source_url"),
    verified: boolean("verified").notNull().default(false), // bio matches the same program's staff page, or another coach's bio names them there (not necessarily independent)
    sortOrder: integer("sort_order").notNull().default(0),
    // Where this stint comes from (pipeline/resolve.py): the person's bio, the program's current staff page,
    // another coach's bio naming them there, or public payroll rows confirming them at this employer.
    sources: jsonb("sources")
      .$type<
        {
          type: "bio" | "staff_page" | "other_bio" | "public_salary_record" | "season_staff_page" | "staff_directory" | "university_page" | "university_press_release";
          url: string | null;
          year?: number; // payroll year as published (see yearBasis) or the staff page's season
          season?: number; // payroll rows: the football season the pay year covers
          sourceId?: string; // payroll rows: data/salary_sources.json id
          title?: string | null; // payroll rows: the job title on the payroll
          yearBasis?: "calendar" | "fiscal" | "snapshot";
          name?: string; // season staff lists: the name as listed
          dates?: boolean; // season staff lists: this list supplied the stint's years
        }[]
      >()
      .notNull()
      .default([]),
    // public_record: a payroll row names this person at this employer in (or next to) these seasons with a
    // compatible title; multi_source: two or more kinds of source; single_source: one kind only.
    corroboration: text("corroboration").$type<"single_source" | "multi_source" | "public_record">().notNull().default("single_source"),
  },
  // start_year: the feed's "new this season" hires and the carousel tracker filter on it.
  (t) => [index("tenures_person_idx").on(t.personId), index("tenures_org_idx").on(t.orgId), index("tenures_start_year_idx").on(t.startYear)],
);

/** Derived coaching-tree relationships, computed by the pipeline from overlapping tenures. */
export const treeEdges = pgTable(
  "tree_edges",
  {
    id: serial("id").primaryKey(),
    kind: edgeKind("kind").notNull(),
    mentorId: text("mentor_id").notNull().references(() => people.id, { onDelete: "cascade" }), // for worked_alongside: the lexicographically smaller id
    menteeId: text("mentee_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organizations.id),
    startYear: integer("start_year"),
    endYear: integer("end_year"),
  },
  (t) => [index("tree_mentor_idx").on(t.mentorId), index("tree_mentee_idx").on(t.menteeId)],
);

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  kind: userKind("kind").notNull(),
  personId: text("person_id").references(() => people.id),
  orgId: text("org_id").references(() => organizations.id), // employer's program
  isDemo: boolean("is_demo").notNull().default(true),
});

export const jobs = pgTable(
  "jobs",
  {
    id: serial("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id),
    title: text("title").notNull(),
    roleGroup: roleGroup("role_group").notNull(),
    unit: unit("unit"),
    description: text("description").notNull(),
    location: text("location"),
    employmentType: text("employment_type").notNull().default("Full-time"),
    salaryMin: integer("salary_min"),
    salaryMax: integer("salary_max"),
    postedAt: timestamp("posted_at").notNull().defaultNow(),
    closesAt: timestamp("closes_at"),
    status: text("status").notNull().default("open"),
    source: jobSource("source").notNull().default("native"),
    /** The official posting (aggregated listings): the Apply action opens it. */
    sourceUrl: text("source_url"),
    /**
     * Aggregated listings (source "aggregated", from data/jobs_public.json): the school's own posting
     * ID, the careers platform it was read from ("workday", "pageup", "custom"…) and when it was read.
     * Description text is never stored for them; the page shows the facts and links to the posting.
     */
    postingId: text("posting_id"),
    platform: text("platform"),
    fetchedAt: timestamp("fetched_at"),
    /**
     * False when the careers site lists no posted date: posted_at then holds fetched_at (for ordering
     * only) and the UI says "Not listed" rather than showing it as a posted date.
     */
    postedAtKnown: boolean("posted_at_known").notNull().default(true),
    /** Pay period of salary_min/max as posted: "year" | "month" | "hour" (null: not posted or yearly). */
    salaryUnit: text("salary_unit"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    isDemo: boolean("is_demo").notNull().default(false),
    /**
     * Listings posted from a shared demo account belong to the browser that posted them (the random
     * id in its httpOnly demo scope cookie, lib/demo-scope.ts) and are shown only there, labeled
     * "Demo listing". Null = a seeded or real listing everyone sees.
     */
    demoScope: text("demo_scope"),
  },
  (t) => [index("jobs_org_idx").on(t.orgId), index("jobs_posted_idx").on(t.postedAt), index("jobs_demo_scope_idx").on(t.demoScope)],
);

export const connections = pgTable(
  "connections",
  {
    id: serial("id").primaryKey(),
    requesterId: text("requester_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    addresseeId: text("addressee_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"), // pending | accepted
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("connections_pair_idx").on(t.requesterId, t.addresseeId)],
);

/** "Open to opportunities": private, never shown on the public profile. */
export const availability = pgTable("availability", {
  personId: text("person_id").primaryKey().references(() => people.id, { onDelete: "cascade" }),
  open: boolean("open").notNull().default(false),
  audience: audience("audience").notNull().default("all_except_current"),
  selectedOrgIds: jsonb("selected_org_ids").$type<string[]>().notNull().default([]),
  roles: jsonb("roles").$type<string[]>().notNull().default([]),
  regions: jsonb("regions").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const claims = pgTable(
  "claims",
  {
    id: serial("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id),
    email: text("email").notNull(),
    status: text("status").notNull().default("started"), // started | verified | published
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  // One claim per (person, user): a repeat publish updates the row (submitClaim upserts on this).
  (t) => [uniqueIndex("claims_person_user_idx").on(t.personId, t.userId)],
);

export const shortlists = pgTable(
  "shortlists",
  {
    id: serial("id").primaryKey(),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    /**
     * Searches written from a shared demo account belong to one browser (its demo scope, lib/demo-scope.ts):
     * the search opened with a demo listing (jobs.demoScope), and a browser's own copy of a seeded search.
     * Null = a seeded or real search.
     */
    demoScope: text("demo_scope"),
    /** A browser's copy of a seeded search: the seeded search it was copied from (and stands in for). */
    clonedFromId: integer("cloned_from_id").references((): AnyPgColumn => shortlists.id, { onDelete: "cascade" }),
    /** When a scoped search is deleted (demo pipeline TTL). Null on seeded and real searches. */
    demoExpiresAt: timestamp("demo_expires_at"),
  },
  // One copy of a seeded search per browser, even when its first writes race (NULLs stay distinct).
  (t) => [uniqueIndex("shortlists_clone_scope_idx").on(t.clonedFromId, t.demoScope)],
);

export const shortlistEntries = pgTable(
  "shortlist_entries",
  {
    id: serial("id").primaryKey(),
    shortlistId: integer("shortlist_id").notNull().references(() => shortlists.id, { onDelete: "cascade" }),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    stage: pipelineStage("stage").notNull().default("sourced"),
    note: text("note"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  // A coach is in a search at most once, even when two adds race (addToPipeline inserts ON CONFLICT DO NOTHING).
  (t) => [uniqueIndex("shortlist_entries_list_person_idx").on(t.shortlistId, t.personId)],
);

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    threadId: text("thread_id").notNull(), // sorted pair of user ids joined by ":"
    fromUserId: text("from_user_id").notNull().references(() => users.id),
    toUserId: text("to_user_id").notNull().references(() => users.id),
    body: text("body").notNull(),
    sentAt: timestamp("sent_at").notNull().defaultNow(),
    readAt: timestamp("read_at"),
    isDemo: boolean("is_demo").notNull().default(false),
  },
  // to_user_id: the shell's unread count runs on every signed-in page.
  (t) => [index("messages_thread_idx").on(t.threadId), index("messages_to_user_idx").on(t.toUserId)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    readAt: timestamp("read_at"),
  },
  // The shell's new-notification count and the notifications page read by user.
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)],
);

export const profileViews = pgTable(
  "profile_views",
  {
    id: serial("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    viewerUserId: text("viewer_user_id").references(() => users.id),
    viewedAt: timestamp("viewed_at").notNull().defaultNow(),
  },
  // Profile-view counts are per person over a recent window, and every profile visit appends a row.
  (t) => [index("profile_views_person_idx").on(t.personId, t.viewedAt)],
);

/*
 * Coach-provided profile data (the owner's "Edit profile", /in/[slug]/edit). Kept apart from the sourced
 * record: `people` and `tenures` are never written by an edit, so what the sources say is always there to
 * compare with and to fall back to. Once a coach owns the profile, the profile shows these in place of the
 * sourced About, headline and Experience list.
 *
 * demo_scope: edits made from the shared coach demo account belong to one browser (lib/demo-scope.ts) and
 * are shown only there, in the owner view; the demo coach is a real person whose public record stays
 * unclaimed. Null = the claimed coach's own edits, shown to everyone.
 */
export const profileEdits = pgTable(
  "profile_edits",
  {
    id: serial("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    demoScope: text("demo_scope"),
    /** Coach-written About; replaces the quoted staff bio. Null = not set. */
    about: text("about"),
    /** Coach-written headline ("Special Teams Coordinator"), shown before "at {program}". Null = not set. */
    headline: text("headline"),
    /** The Experience list comes from coach_stints (copied from the sourced stints on the first edit). */
    experienceEdited: boolean("experience_edited").notNull().default(false),
    editedByUserId: text("edited_by_user_id").references(() => users.id),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("profile_edits_person_scope_idx").on(t.personId, t.demoScope)],
);

/** A coach-provided stint. source is always "coach"; from_tenure_id names the sourced stint it started as. */
export const coachStints = pgTable(
  "coach_stints",
  {
    id: serial("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    demoScope: text("demo_scope"),
    /** A known organization, or null with org_name for one typed in free text. */
    orgId: text("org_id").references(() => organizations.id),
    orgName: text("org_name"),
    role: text("role").notNull(),
    roleGroup: roleGroup("role_group").notNull().default("other"),
    unit: unit("unit"),
    sport: text("sport").notNull().default("football"),
    startYear: integer("start_year"),
    endYear: integer("end_year"),
    isCurrent: boolean("is_current").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    position: integer("position").notNull().default(0),
    source: text("source").notNull().default("coach"),
    fromTenureId: integer("from_tenure_id").references(() => tenures.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("coach_stints_person_scope_idx").on(t.personId, t.demoScope)],
);

/*
 * A logo uploaded for a program by its own account (the program page's "Logo" dialog): PNG, SVG or WebP up
 * to 1 MB, stored processed (sanitised SVG, or WebP at most 256 px) and served by /api/program-logo/[id].
 * source is always "user_upload"; uploaded_by_user_id records who uploaded it. It overrides the school-site
 * and Wikimedia Commons logos.
 *
 * demo_scope: an upload from a shared demo account (the demo athletic director's real program) belongs to
 * the browser that made it (lib/demo-scope.ts) and is shown only there; the program's public logo is not
 * changed. Null = the program's own (non-demo) account: it becomes organizations.logo_url for everyone, and
 * the logo it replaced is kept here to restore on removal.
 */
export const programLogos = pgTable(
  "program_logos",
  {
    id: serial("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    demoScope: text("demo_scope"),
    source: text("source").notNull().default("user_upload"),
    uploadedByUserId: text("uploaded_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** "svg" | "webp" */
    kind: text("kind").notNull(),
    contentType: text("content_type").notNull(),
    /** The processed file, base64. */
    data: text("data").notNull(),
    bytes: integer("bytes").notNull(),
    tile: text("tile").notNull().default("light"),
    /** The uploader's original file name (display only). */
    fileName: text("file_name"),
    previousLogoUrl: text("previous_logo_url"),
    previousLogoTile: text("previous_logo_tile"),
    previousLogoSource: text("previous_logo_source"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("program_logos_org_scope_idx").on(t.orgId, t.demoScope)],
);

/*
 * Public payroll rows for football staff (data/salary_observations.json, pipeline/salaries.py): state payroll
 * datasets, one row per person, title and year as published. Names are not stored; person_id is set only
 * where resolve.py tied the row to a coach's stint (tenures.sources public_salary_record) and the payroll
 * name agrees. Read for recommended openings only: what a similar role paid at a program, and a coach's own
 * latest figure, shown to that coach alone.
 */
export const payrollRows = pgTable(
  "payroll_rows",
  {
    id: serial("id").primaryKey(),
    /** The program (organizations.id space; not every payroll employer has an organizations row). */
    orgId: text("org_id").notNull(),
    title: text("title").notNull(),
    /** Payroll year as published (calendar, fiscal or snapshot; see year_basis). */
    year: integer("year").notNull(),
    yearBasis: text("year_basis"),
    /** Whole dollars. */
    pay: integer("pay").notNull(),
    /** As the dataset labels it: "gross_paid", "budgeted_salary", "annual_salary"... */
    payType: text("pay_type"),
    sourceId: text("source_id").notNull(),
    sourceUrl: text("source_url"),
    personId: text("person_id").references(() => people.id, { onDelete: "set null" }),
  },
  (t) => [index("payroll_rows_org_idx").on(t.orgId, t.year), index("payroll_rows_person_idx").on(t.personId)],
);

/*
 * Who runs athletics at a program (data/program_admins.json, pipeline/athletic_directors.py + ad_merge.py): the
 * athletic director (hires head coaches, approves assistant hires) and, only when a page says so, the football
 * sport administrator. title is exactly as the school's staff directory publishes it; stated_by says how we know
 * the football administrator ("directory_title" or "bio", with the words in evidence).
 */
export const programAdmins = pgTable(
  "program_admins",
  {
    id: serial("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id),
    personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    /** "athletic_director" | "football_administrator" */
    kind: text("kind").$type<"athletic_director" | "football_administrator">().notNull(),
    title: text("title").notNull(),
    directoryUrl: text("directory_url"),
    bioUrl: text("bio_url"),
    /** AD: "directory_title" (athletics staff directory) | "university_page" | "university_press_release";
     *  football administrator: "directory_title" | "bio". directoryUrl is the page that lists the person. */
    statedBy: text("stated_by"),
    evidence: text("evidence"),
  },
  (t) => [index("program_admins_org_idx").on(t.orgId), index("program_admins_person_idx").on(t.personId)],
);

/*
 * Administrator-coach links (tree_edges.json rows with context "administration"), kept out of the coaching tree:
 * - worked_alongside: an administration stint and a football coaching stint at one school overlap.
 * - hired_by: the AD was already AD in the season the head coach's stint there started. Inferred from
 *   overlapping dates (basis "inferred_from_dates"), never a stated fact; shown as "AD when hired".
 * They join the connection graph (Your way in, hiring manager routes), not tree pages or tree counts.
 */
export const adminEdges = pgTable(
  "admin_edges",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").$type<"worked_alongside" | "hired_by">().notNull(),
    adminId: text("admin_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    coachId: text("coach_id").notNull().references(() => people.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organizations.id),
    startYear: integer("start_year"),
    endYear: integer("end_year"),
    /** "inferred_from_dates" (the AD's stint started before the head coach's first season) or "stated_in_bio". */
    basis: text("basis"),
    /** For a hire stated in the AD's bio: the sentence (at most 20 words) and the bio's URL. */
    evidence: text("evidence"),
    sourceUrl: text("source_url"),
  },
  (t) => [index("admin_edges_admin_idx").on(t.adminId), index("admin_edges_coach_idx").on(t.coachId)],
);
