import { isSupportedTimezone } from "./time.js";
import type {
  PlatformDriverKind,
  SchoolLevel,
  SchoolSignInProvider,
  UniversityId,
  UniversityManifestSummary,
} from "@hayzen/contracts";

export interface BrightspaceDriverConfig {
  readonly driver: "brightspace_d2l";
  readonly origin: string;
  /** Optional text pattern of the SSO button on /d2l/login so Hayzen can auto-initiate SAML. */
  readonly ssoButtonPattern?: string;
  /**
   * Brightspace role ids whose classlist entries name the course instructor (they differ per school).
   * Sync asks only for these roles, so classmates are never read; leave unset to skip the lookup.
   */
  readonly instructorRoleIds?: ReadonlyArray<number>;
}

export interface CanvasDriverConfig {
  readonly driver: "canvas_lms";
  readonly origin: string;
  /** Default IANA zone when Canvas omits the course's time zone. */
  readonly timeZone: string;
}

export interface MoodleDriverConfig {
  readonly driver: "moodle_lms";
  readonly origin: string;
  /** Installation prefix such as "/moodle"; omit when Moodle is at the origin root. */
  readonly basePath?: string;
  readonly timeZone: string;
}

export interface BannerSsbDriverConfig {
  readonly driver: "ellucian_banner_ssb";
  readonly origin: string;
  /** SSO handoff URL that mints a fresh Banner SESSID from the shared university SSO session. */
  readonly ssoEntryUrl: string;
  /** Base path prefix for Banner SSB procedures, e.g. "/prod". */
  readonly basePath: string;
  /** Path to detailed schedule procedure (default: "bwskfshd.P_CrseSchdDetl"). */
  readonly detailScheduleProc?: string;
  /** Path to final grades term selector (default: "bwskogrd.P_ViewTermGrde"). */
  readonly gradesTermProc?: string;
  /** Path to final grades POST procedure (default: "bwskogrd.P_ViewGrde"). */
  readonly gradesViewProc?: string;
  /** Path to registration status procedure (default: "bwskrsta.P_RegsStatusDisp"). */
  readonly regStatusProc?: string;
  /** Path to holds procedure (default: "bwskoacc.P_ViewHold"). */
  readonly holdsProc?: string;
  /** Optional university-specific exam schedule POST procedure (e.g. Carleton's "pkg_exam_class_list.p_exam_list"). */
  readonly examListProc?: string;
}

export interface UAchieveAuditDriverConfig {
  readonly driver: "uachieve_audit";
  readonly origin: string;
  readonly dashboardUrl: string;
  readonly listPath: string;
  readonly createPath: string;
}

/**
 * Oracle PeopleSoft Campus Solutions student self-service (e.g. uOttawa uoCampus).
 * Components are addressed as `${origin}${componentBase}${component}`.
 */
export interface PeopleSoftCsDriverConfig {
  readonly driver: "peoplesoft_cs";
  readonly origin: string;
  /** Content-servlet prefix that serves bare component HTML, e.g. "/psc/csprpr9www/EMPLOYEE/SA/c/". */
  readonly componentBase: string;
  /** Student Center: where sign-in lands, and the source of the Holds box. */
  readonly studentCenter: string;
  /** My Class Schedule (list view), e.g. "SA_LEARNER_SERVICES.SSR_SSENRL_LIST.GBL". */
  readonly classSchedule: string;
  /** My Exam Schedule; leave unset when the school does not publish exams there. */
  readonly examSchedule?: string;
  /** My Course History: every graded course in one page, used for the transcript and CGPA. */
  readonly courseHistory: string;
}

/** PeopleSoft Academic Advisement ("My Academic Requirements") as the degree audit. */
export interface PeopleSoftAdvisementDriverConfig {
  readonly driver: "peoplesoft_cs";
  readonly origin: string;
  readonly componentBase: string;
  readonly academicRequirements: string;
}

export type SisDriverConfig = BannerSsbDriverConfig | PeopleSoftCsDriverConfig;
export type AuditDriverConfig = UAchieveAuditDriverConfig | PeopleSoftAdvisementDriverConfig;

export interface UniversityProfile {
  readonly id: UniversityId;
  readonly name: string;
  readonly shortName: string;
  readonly domain: string;
  readonly brightspaceOrigin?: string;
  readonly portalName: string;
  readonly portalUrl: string;
  readonly gpaMaximum: number;
  readonly courseExample: string;
  readonly letterGrades: ReadonlyArray<readonly [string, number]>;
  /** Grade letter → numeric GPA points on this university's scale (used by deterministic CGPA engine). */
  readonly gradePoints: Readonly<Record<string, number>>;
  /** Final grades that earn no credit (default: F only). */
  readonly failingGrades?: ReadonlyArray<string>;
  /** Non-letter failing grades that still count in the GPA at 0 points (uOttawa: EIN, ABS). */
  readonly zeroPointGrades?: ReadonlyArray<string>;
  /** Shared SSO identity provider hostname (when one sign-in unlocks LMS + SIS + Audit). */
  readonly ssoIdpHost?: string;
  readonly lms?: BrightspaceDriverConfig | CanvasDriverConfig | MoodleDriverConfig;
  readonly sis?: SisDriverConfig;
  readonly audit?: AuditDriverConfig;
  /** "university" (default) or "secondary" for high schools. Secondary schools get no CGPA, SIS or degree audit UI. */
  readonly level?: SchoolLevel;
  /** Grouping label for school pickers, e.g. "Ontario". */
  readonly region?: string;
  /** Who runs the sign-in page. Google sign-in may refuse to load inside Hayzen's embedded window. */
  readonly signInProvider?: SchoolSignInProvider;
  /** Label below the lowest `letterGrades` cut-off (default "F"; Ontario secondary uses "R"). */
  readonly failingGrade?: string;
  /** Offer Google Classroom next to (or instead of) the LMS. Defaults to true for secondary schools. */
  readonly googleClassroom?: boolean;
}

export function schoolLevel(profile: Pick<UniversityProfile, "level">): SchoolLevel {
  return profile.level ?? "university";
}

const CARLETON_GRADE_POINTS: Readonly<Record<string, number>> = {
  "A+": 12,
  A: 11,
  "A-": 10,
  "B+": 9,
  B: 8,
  "B-": 7,
  "C+": 6,
  C: 5,
  "C-": 4,
  "D+": 3,
  D: 2,
  "D-": 1,
  F: 0,
};

/** uOttawa Academic Regulation A-3.1: there is no B-, C- or D-, and E is worth 1. */
const UOTTAWA_GRADE_POINTS: Readonly<Record<string, number>> = {
  "A+": 10,
  A: 9,
  "A-": 8,
  "B+": 7,
  B: 6,
  "C+": 5,
  C: 4,
  "D+": 3,
  D: 2,
  E: 1,
  F: 0,
};

/**
 * Ontario achievement-level chart for secondary marks (percent → level), as used on Ontario
 * report cards and rubrics. Below 50% is "R" (credit not yet earned).
 */
const ONTARIO_SECONDARY_LEVELS: ReadonlyArray<readonly [string, number]> = [
  ["Level 4+", 95],
  ["Level 4", 87],
  ["Level 4-", 80],
  ["Level 3+", 77],
  ["Level 3", 73],
  ["Level 3-", 70],
  ["Level 2+", 67],
  ["Level 2", 63],
  ["Level 2-", 60],
  ["Level 1+", 57],
  ["Level 1", 53],
  ["Level 1-", 50],
];

/**
 * Ontario's Virtual Learning Environment (VLE) is Brightspace, run by the Ministry of Education at
 * `https://<board>.elearningontario.ca` for each school board. Every host below was checked live
 * (Dec 2026): `/d2l/login` answers, and the board name is the login page's own title. The sign-in
 * provider is where `/d2l/login` lands in an Electron window set up like Hayzen's sign-in window
 * (Microsoft Entra, Google SAML, or the board's own ADFS); unset when the board shows its own
 * login page with several buttons.
 * Boards not listed here either were not found under an obvious host name or don't use the VLE.
 */
const ONTARIO_VLE_BOARDS: ReadonlyArray<
  readonly [id: string, name: string, shortName: string, signIn?: SchoolSignInProvider]
> = [
  ["adsb", "Algoma District School Board", "Algoma DSB", "microsoft"],
  ["alcdsb", "Algonquin and Lakeshore Catholic District School Board", "ALCDSB", "microsoft"],
  ["amdsb", "Avon Maitland District School Board", "Avon Maitland DSB", "microsoft"],
  ["bwdsb", "Bluewater District School Board", "Bluewater DSB", "microsoft"],
  ["bhncdsb", "Brant Haldimand Norfolk Catholic District School Board", "BHNCDSB"],
  ["bgcdsb", "Bruce-Grey Catholic District School Board", "Bruce-Grey CDSB", "microsoft"],
  ["cdsbeo", "Catholic District School Board of Eastern Ontario", "CDSBEO", "microsoft"],
  ["dsbn", "District School Board of Niagara", "DSBN", "microsoft"],
  ["dpcdsb", "Dufferin-Peel Catholic District School Board", "Dufferin-Peel CDSB", "microsoft"],
  ["durham", "Durham District School Board", "Durham DSB", "microsoft"],
  ["gedsb", "Grand Erie District School Board", "Grand Erie DSB", "microsoft"],
  ["gecdsb", "Greater Essex County District School Board", "Greater Essex DSB", "microsoft"],
  ["hcdsb", "Halton Catholic District School Board", "Halton CDSB", "microsoft"],
  ["hdsb", "Halton District School Board", "Halton DSB", "google"],
  ["hwcdsb", "Hamilton-Wentworth Catholic District School Board", "HWCDSB", "microsoft"],
  ["hwdsb", "Hamilton-Wentworth District School Board", "HWDSB", "microsoft"],
  ["hpedsb", "Hastings and Prince Edward District School Board", "HPEDSB", "microsoft"],
  ["hpcdsb", "Huron Perth Catholic District School Board", "Huron Perth CDSB"],
  ["hscdsb", "Huron-Superior Catholic District School Board", "Huron-Superior CDSB", "google"],
  ["kprdsb", "Kawartha Pine Ridge District School Board", "KPRDSB", "microsoft"],
  ["kpdsb", "Keewatin-Patricia District School Board", "Keewatin-Patricia DSB"],
  ["kcdsb", "Kenora Catholic District School Board", "Kenora CDSB", "microsoft"],
  ["lkdsb", "Lambton Kent District School Board", "Lambton Kent DSB", "microsoft"],
  ["ldsb", "Limestone District School Board", "Limestone DSB", "microsoft"],
  ["ldcsb", "London District Catholic School Board", "London Catholic", "microsoft"],
  ["nndsb", "Near North District School Board", "Near North DSB", "other"],
  ["ncdsb", "Northeastern Catholic District School Board", "Northeastern CDSB"],
  ["npsc", "Nipissing-Parry Sound Catholic District School Board", "NPSCDSB", "microsoft"],
  ["ocsb", "Ottawa Catholic School Board", "OCSB"],
  ["ocdsb", "Ottawa-Carleton District School Board", "OCDSB", "microsoft"],
  ["pdsb", "Peel District School Board", "Peel DSB", "microsoft"],
  [
    "pvnccdsb",
    "Peterborough Victoria Northumberland and Clarington Catholic District School Board",
    "PVNC Catholic",
    "microsoft",
  ],
  ["rdsb", "Rainbow District School Board", "Rainbow DSB"],
  ["rrdsb", "Rainy River District School Board", "Rainy River DSB", "microsoft"],
  ["rccdsb", "Renfrew County Catholic District School Board", "Renfrew County CDSB", "microsoft"],
  ["rcdsb", "Renfrew County District School Board", "Renfrew County DSB"],
  ["sccdsb", "St. Clair Catholic District School Board", "St. Clair CDSB", "microsoft"],
  ["scdsb", "Simcoe County District School Board", "Simcoe County DSB", "microsoft"],
  ["smcdsb", "Simcoe Muskoka Catholic District School Board", "Simcoe Muskoka CDSB", "microsoft"],
  ["sncdsb", "Superior North Catholic District School Board", "Superior North CDSB", "google"],
  ["sgdsb", "Superior-Greenstone District School Board", "Superior-Greenstone DSB", "microsoft"],
  ["tvdsb", "Thames Valley District School Board", "Thames Valley DSB"],
  ["tbcdsb", "Thunder Bay Catholic District School Board", "Thunder Bay CDSB"],
  ["tcdsb", "Toronto Catholic District School Board", "TCDSB", "microsoft"],
  ["tdsb", "Toronto District School Board", "TDSB", "microsoft"],
  ["tldsb", "Trillium Lakelands District School Board", "Trillium Lakelands DSB"],
  ["ucdsb", "Upper Canada District School Board", "Upper Canada DSB", "microsoft"],
  ["ugdsb", "Upper Grand District School Board", "Upper Grand DSB", "google"],
  ["wcdsb", "Waterloo Catholic District School Board", "Waterloo CDSB", "microsoft"],
  ["wrdsb", "Waterloo Region District School Board", "Waterloo Region DSB", "microsoft"],
  ["wecdsb", "Windsor-Essex Catholic District School Board", "Windsor-Essex CDSB", "google"],
  ["ycdsb", "York Catholic District School Board", "York CDSB", "microsoft"],
  ["yrdsb", "York Region District School Board", "YRDSB"],
];

/** Builds a high-school profile for an Ontario board that uses the provincial Brightspace VLE. */
export function ontarioVleBoard(
  id: string,
  name: string,
  shortName: string,
  signInProvider?: SchoolSignInProvider,
): UniversityProfile {
  const origin = `https://${id}.elearningontario.ca`;
  return {
    id,
    name,
    shortName,
    domain: `${id}.elearningontario.ca`,
    brightspaceOrigin: origin,
    portalName: "the VLE",
    portalUrl: `${origin}/`,
    // Ontario secondary marks are percentages; the "GPA" is the credit average out of 100.
    gpaMaximum: 100,
    courseExample: "MCR3U",
    letterGrades: ONTARIO_SECONDARY_LEVELS,
    gradePoints: {},
    failingGrade: "R",
    level: "secondary",
    region: "Ontario",
    googleClassroom: true,
    ...(signInProvider ? { signInProvider } : {}),
    lms: { driver: "brightspace_d2l", origin },
  };
}

/**
 * For students whose school is not listed (or uses only Google Classroom): no school LMS, just
 * Classroom and Hayzen's own planner. Percent grades, no letter scale.
 */
const GOOGLE_CLASSROOM_ONLY: UniversityProfile = {
  id: "classroom",
  name: "Other high school (Google Classroom)",
  shortName: "High school",
  domain: "classroom.google.com",
  brightspaceOrigin: "https://classroom.google.com",
  portalName: "Google Classroom",
  portalUrl: "https://classroom.google.com/",
  gpaMaximum: 100,
  courseExample: "English 10",
  letterGrades: [
    ["A", 90],
    ["B", 80],
    ["C", 70],
    ["D", 60],
  ],
  gradePoints: {},
  level: "secondary",
  signInProvider: "google",
  googleClassroom: true,
};

const BUILTIN_UNIVERSITIES: Record<string, UniversityProfile> = Object.assign(
  Object.create(null) as Record<string, UniversityProfile>,
  {
    carleton: {
      id: "carleton",
      name: "Carleton University",
      shortName: "Carleton",
      domain: "carleton.ca",
      brightspaceOrigin: "https://brightspace.carleton.ca",
      portalName: "Carleton Central",
      portalUrl: "https://central.carleton.ca/",
      gpaMaximum: 12,
      courseExample: "COMP 3005",
      ssoIdpHost: "cufed.carleton.ca",
      letterGrades: [
        ["A+", 90],
        ["A", 85],
        ["A-", 80],
        ["B+", 77],
        ["B", 73],
        ["B-", 70],
        ["C+", 67],
        ["C", 63],
        ["C-", 60],
        ["D+", 57],
        ["D", 53],
        ["D-", 50],
      ],
      gradePoints: CARLETON_GRADE_POINTS,
      lms: {
        driver: "brightspace_d2l",
        origin: "https://brightspace.carleton.ca",
        ssoButtonPattern: "MyCarletonOne",
        instructorRoleIds: [109],
      },
      sis: {
        driver: "ellucian_banner_ssb",
        origin: "https://central.carleton.ca",
        ssoEntryUrl: "https://ssoman.carleton.ca/ssomanager/c/SSB",
        basePath: "/prod",
        detailScheduleProc: "bwskfshd.P_CrseSchdDetl",
        gradesTermProc: "bwskogrd.P_ViewTermGrde",
        gradesViewProc: "bwskogrd.P_ViewGrde",
        regStatusProc: "bwskrsta.P_RegsStatusDisp",
        holdsProc: "bwskoacc.P_ViewHold",
        examListProc: "pkg_exam_class_list.p_exam_list",
      },
      audit: {
        driver: "uachieve_audit",
        origin: "https://carleton.uachieve.com",
        dashboardUrl: "https://carleton.uachieve.com/dashboard",
        listPath: "/selfservice/audit/list.html",
        createPath: "/selfservice/audit/create.html",
      },
    },
    uottawa: {
      id: "uottawa",
      name: "University of Ottawa",
      shortName: "uOttawa",
      domain: "uottawa.ca",
      brightspaceOrigin: "https://uottawa.brightspace.com",
      portalName: "uoCampus",
      portalUrl: "https://uozone2.uottawa.ca/",
      gpaMaximum: 10,
      courseExample: "ITI 1120",
      // Brightspace and uoCampus both sign in through the university's Microsoft Entra tenant.
      ssoIdpHost: "login.microsoftonline.com",
      letterGrades: [
        ["A+", 90],
        ["A", 85],
        ["A-", 80],
        ["B+", 75],
        ["B", 70],
        ["C+", 65],
        ["C", 60],
        ["D+", 55],
        ["D", 50],
        ["E", 40],
      ],
      gradePoints: UOTTAWA_GRADE_POINTS,
      // EIN (failure/incomplete) and ABS (absent) count as 0 in the CGPA; E and F earn no credit.
      // Checked against uoCampus's official cumulative GPA and passed units.
      failingGrades: ["E", "F", "EIN", "ABS"],
      zeroPointGrades: ["EIN", "ABS"],
      lms: {
        driver: "brightspace_d2l",
        origin: "https://uottawa.brightspace.com",
        // Students get 403 on every classlist route, so the instructor lookup stays off.
      },
      sis: {
        driver: "peoplesoft_cs",
        origin: "https://www.uocampus.uottawa.ca",
        componentBase: "/psc/csprpr9www/EMPLOYEE/SA/c/",
        studentCenter: "SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL",
        classSchedule: "SA_LEARNER_SERVICES.SSR_SSENRL_LIST.GBL",
        examSchedule: "SA_LEARNER_SERVICES.SSR_SSENRL_EXAM_L.GBL",
        courseHistory: "SA_LEARNER_SERVICES.SSS_MY_CRSEHIST.GBL",
      },
      audit: {
        driver: "peoplesoft_cs",
        origin: "https://www.uocampus.uottawa.ca",
        componentBase: "/psc/csprpr9www/EMPLOYEE/SA/c/",
        academicRequirements: "SA_LEARNER_SERVICES.SAA_SS_DPR_ADB.GBL",
      },
    },
  },
);

for (const [id, name, shortName, signIn] of ONTARIO_VLE_BOARDS) {
  BUILTIN_UNIVERSITIES[id] = ontarioVleBoard(id, name, shortName, signIn);
}
BUILTIN_UNIVERSITIES[GOOGLE_CLASSROOM_ONLY.id] = GOOGLE_CLASSROOM_ONLY;

export const UNIVERSITIES: Readonly<Record<string, UniversityProfile>> = BUILTIN_UNIVERSITIES;

const RESERVED_PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertHttpsUrl(value: string, field: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid URL for ${field}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${field} must use https://`);
  }
}

function assertComponentBase(value: string, field: string): void {
  if (!/^\/[A-Za-z0-9_./-]*\/$/.test(value) || value.includes("..") || value.startsWith("//")) {
    throw new Error(`${field} must be an absolute path ending in /`);
  }
}

/** URLs are built as `${origin}${path}`, so the origin must be bare: no trailing slash or path. */
function assertBareOrigin(value: string, field: string): void {
  assertHttpsUrl(value, field);
  if (new URL(value).origin !== value) {
    throw new Error(`${field} must be a bare origin like https://sis.example.edu`);
  }
}

/** PeopleSoft component names are appended to componentBase, so they must be a single plain segment. */
function assertComponentName(value: unknown, field: string): void {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value) ||
    value.includes("..")
  ) {
    throw new Error(`${field} must be a PeopleSoft component name like MENU.COMPONENT.GBL`);
  }
}

/** Register a custom or community-contributed university manifest at runtime. */
export function registerUniversity(profile: UniversityProfile): void {
  if (!profile.id || RESERVED_PROTOTYPE_KEYS.has(profile.id) || !/^[a-z0-9-]+$/.test(profile.id)) {
    throw new Error(`Invalid university id: ${String(profile.id)}`);
  }
  if (profile.brightspaceOrigin) assertHttpsUrl(profile.brightspaceOrigin, "brightspaceOrigin");
  assertHttpsUrl(profile.portalUrl, "portalUrl");
  if (profile.lms) assertHttpsUrl(profile.lms.origin, "lms.origin");
  if (profile.lms && profile.lms.driver !== "brightspace_d2l") {
    assertBareOrigin(profile.lms.origin, "lms.origin");
    if (!isSupportedTimezone(profile.lms.timeZone))
      throw new Error(`${lmsName(profile)} lms.timeZone must be an IANA timezone.`);
    const base = profile.lms.driver === "moodle_lms" ? profile.lms.basePath : undefined;
    if (base !== undefined && !/^(?:\/[A-Za-z0-9_-]+)+$/.test(base))
      throw new Error("Moodle lms.basePath must be a path like /moodle with no trailing slash.");
  } else if (!profile.brightspaceOrigin) {
    throw new Error("brightspaceOrigin is required for a Brightspace manifest.");
  }
  if (profile.sis) {
    assertHttpsUrl(profile.sis.origin, "sis.origin");
    if (profile.sis.driver === "ellucian_banner_ssb")
      assertHttpsUrl(profile.sis.ssoEntryUrl, "sis.ssoEntryUrl");
    else {
      assertBareOrigin(profile.sis.origin, "sis.origin");
      assertComponentBase(profile.sis.componentBase, "sis.componentBase");
      assertComponentName(profile.sis.studentCenter, "sis.studentCenter");
      assertComponentName(profile.sis.classSchedule, "sis.classSchedule");
      if (profile.sis.examSchedule !== undefined)
        assertComponentName(profile.sis.examSchedule, "sis.examSchedule");
      assertComponentName(profile.sis.courseHistory, "sis.courseHistory");
    }
  }
  if (profile.audit) {
    assertHttpsUrl(profile.audit.origin, "audit.origin");
    if (profile.audit.driver === "uachieve_audit")
      assertHttpsUrl(profile.audit.dashboardUrl, "audit.dashboardUrl");
    else {
      assertBareOrigin(profile.audit.origin, "audit.origin");
      assertComponentBase(profile.audit.componentBase, "audit.componentBase");
      assertComponentName(profile.audit.academicRequirements, "audit.academicRequirements");
    }
  }
  BUILTIN_UNIVERSITIES[profile.id] = profile;
}

export const deferralGuides: Readonly<Record<string, string>> = {
  carleton: "https://carleton.ca/registrar/deferral/",
  uottawa:
    "https://www.uottawa.ca/about-us/leadership-governance/policies-regulations/a-8-evaluation-student-learning",
};

export function getUniversity(id: UniversityId = "carleton"): UniversityProfile {
  return (
    (Object.hasOwn(BUILTIN_UNIVERSITIES, id) ? BUILTIN_UNIVERSITIES[id] : undefined) ??
    BUILTIN_UNIVERSITIES.carleton!
  );
}

export function listUniversitySummaries(): UniversityManifestSummary[] {
  return Object.values(BUILTIN_UNIVERSITIES).map((u) => {
    const drivers: PlatformDriverKind[] = [];
    if (u.lms) drivers.push(u.lms.driver);
    if (u.sis) drivers.push(u.sis.driver);
    if (u.audit) drivers.push(u.audit.driver);
    const level = schoolLevel(u);
    const classroom = u.googleClassroom ?? level === "secondary";
    if (classroom) drivers.push("google_classroom");
    return {
      id: u.id,
      name: u.name,
      shortName: u.shortName,
      domain: u.domain,
      portalName: u.portalName,
      gpaMaximum: u.gpaMaximum,
      level,
      ...(u.region ? { region: u.region } : {}),
      ...(u.signInProvider ? { signInProvider: u.signInProvider } : {}),
      drivers,
      capabilities: {
        lms: Boolean(u.lms),
        timetable: Boolean(u.sis),
        exams: Boolean(
          u.sis &&
          (u.sis.driver === "ellucian_banner_ssb" ? u.sis.examListProc : u.sis.examSchedule),
        ),
        officialGrades: Boolean(u.sis),
        degreeAudit: Boolean(u.audit),
        singleSso: Boolean(u.ssoIdpHost && u.lms && u.sis),
        googleClassroom: classroom,
      },
    };
  });
}

export function universityLetterGrade(
  percent: number | null,
  universityId: UniversityId = "carleton",
  finalRounding = false,
): string {
  if (percent === null || !Number.isFinite(percent)) return "—";
  const uni = getUniversity(universityId);
  const value = finalRounding && uni.id === "uottawa" ? Math.round(percent) : percent;
  const match = uni.letterGrades.find(([, min]) => value >= min);
  return match ? match[0] : (uni.failingGrade ?? "F");
}

/** Canvas and Moodle only read JSON through the session; Brightspace also has files, PDFs and the study browser. */
export function isBrightspaceLms(uni: UniversityProfile): boolean {
  return !uni.lms || uni.lms.driver === "brightspace_d2l";
}

export function lmsOrigin(uni: UniversityProfile): string {
  return uni.lms && !isBrightspaceLms(uni) ? uni.lms.origin : (uni.brightspaceOrigin ?? "");
}

export function lmsName(uni: UniversityProfile): "Canvas" | "Moodle" | "Brightspace" {
  if (uni.lms?.driver === "canvas_lms") return "Canvas";
  return uni.lms?.driver === "moodle_lms" ? "Moodle" : "Brightspace";
}

export function lmsHomeUrl(uni: UniversityProfile): string {
  if (uni.lms?.driver === "canvas_lms") return `${uni.lms.origin}/courses`;
  if (uni.lms?.driver === "moodle_lms") return `${uni.lms.origin}${uni.lms.basePath ?? ""}/my/`;
  return `${lmsOrigin(uni)}/d2l/home`;
}

/** A Canvas or Moodle home page on the configured origin. Only an API call proves the session. */
export function isSessionLmsHomeUrl(url: string, uni: UniversityProfile): boolean {
  try {
    const parsed = new URL(url);
    const lms = uni.lms;
    if (!lms || lms.driver === "brightspace_d2l") return false;
    if (parsed.protocol !== "https:" || parsed.origin !== lms.origin) return false;
    if (lms.driver === "canvas_lms")
      return /^\/(?:courses(?:\/\d+)?\/?|dashboard\/?)?$/.test(parsed.pathname);
    const base = lms.basePath ?? "";
    return (
      parsed.pathname.startsWith(base) &&
      /^\/my\/(?:index\.php|courses\.php)?$/.test(parsed.pathname.slice(base.length))
    );
  } catch {
    return false;
  }
}

export function isBrightspaceHomeUrl(url: string, universityId: UniversityId): boolean {
  try {
    const uni = getUniversity(universityId);
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.origin === uni.brightspaceOrigin &&
      /^\/d2l\/home(?:\/\d+)?\/?$/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

/** Where the SIS sign-in starts: Banner's SSO hand-off URL, or the PeopleSoft Student Center. */
export function sisEntryUrl(uni: UniversityProfile): string | null {
  if (!uni.sis) return null;
  return uni.sis.driver === "ellucian_banner_ssb"
    ? uni.sis.ssoEntryUrl
    : `${uni.sis.origin}${uni.sis.componentBase}${uni.sis.studentCenter}`;
}

/** Page that opens the student's degree audit (uAchieve audit list, or PeopleSoft My Academic Requirements). */
export function auditEntryUrl(uni: UniversityProfile): string | null {
  if (!uni.audit) return null;
  return uni.audit.driver === "uachieve_audit"
    ? `${uni.audit.origin}${uni.audit.listPath}`
    : `${uni.audit.origin}${uni.audit.componentBase}${uni.audit.academicRequirements}`;
}

/** True when the SIS sign-in window has reached an authenticated page of this university's SIS. */
export function isSisHomeUrl(url: string, universityId: UniversityId): boolean {
  const uni = getUniversity(universityId);
  if (uni.sis?.driver === "peoplesoft_cs")
    return isPeopleSoftHomeUrl(url, uni.sis.origin, uni.sis.componentBase);
  return isBannerHomeUrl(url, universityId);
}

/** A PeopleSoft component page (not the sign-on or sign-out page, nor the SAML landing script). */
export function isPeopleSoftHomeUrl(url: string, origin: string, componentBase: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.origin === new URL(origin).origin &&
      parsed.pathname.startsWith(componentBase) &&
      !/(?:^|[?&])cmd=(?:login|logout)\b/i.test(parsed.search)
    );
  } catch {
    return false;
  }
}

export function isBannerHomeUrl(url: string, universityId: UniversityId): boolean {
  try {
    const uni = getUniversity(universityId);
    if (uni.sis?.driver !== "ellucian_banner_ssb") return false;
    const parsed = new URL(url);
    const base = uni.sis.basePath.replace(/\/+$/, "");
    const inBasePath = parsed.pathname === base || parsed.pathname.startsWith(`${base}/`);
    const isAuthOrLogout =
      /logout|twbkwbis\.p_(?:www|val)login/i.test(parsed.pathname) ||
      /wsignout1\.0|(?:^|[?&])wa=wsignout/i.test(parsed.search);
    return (
      parsed.protocol === "https:" &&
      parsed.origin === uni.sis.origin &&
      inBasePath &&
      !isAuthOrLogout
    );
  } catch {
    return false;
  }
}
