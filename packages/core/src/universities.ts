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

export interface UniversityProfile {
  readonly id: UniversityId;
  readonly name: string;
  readonly shortName: string;
  readonly domain: string;
  readonly brightspaceOrigin: string;
  readonly portalName: string;
  readonly portalUrl: string;
  readonly gpaMaximum: number;
  readonly courseExample: string;
  readonly letterGrades: ReadonlyArray<readonly [string, number]>;
  /** Grade letter → numeric GPA points on this university's scale (used by deterministic CGPA engine). */
  readonly gradePoints: Readonly<Record<string, number>>;
  /** Shared SSO identity provider hostname (when one sign-in unlocks LMS + SIS + Audit). */
  readonly ssoIdpHost?: string;
  readonly lms?: BrightspaceDriverConfig;
  readonly sis?: BannerSsbDriverConfig;
  readonly audit?: UAchieveAuditDriverConfig;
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

const UOTTAWA_GRADE_POINTS: Readonly<Record<string, number>> = {
  "A+": 10,
  A: 9,
  "A-": 8,
  "B+": 7,
  B: 6,
  "B-": 5,
  "C+": 4,
  C: 3,
  "D+": 2,
  D: 1,
  E: 0,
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
const ONTARIO_VLE_BOARDS: ReadonlyArray<readonly [id: string, name: string, shortName: string, signIn?: SchoolSignInProvider]> = [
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
  ["pvnccdsb", "Peterborough Victoria Northumberland and Clarington Catholic District School Board", "PVNC Catholic", "microsoft"],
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
    portalName: "uoZone",
    portalUrl: "https://uozone2.uottawa.ca/",
    gpaMaximum: 10,
    courseExample: "ITI 1120",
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
    lms: {
      driver: "brightspace_d2l",
      origin: "https://uottawa.brightspace.com",
    },
  },
});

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

/** Register a custom or community-contributed university manifest at runtime. */
export function registerUniversity(profile: UniversityProfile): void {
  if (!profile.id || RESERVED_PROTOTYPE_KEYS.has(profile.id) || !/^[a-z0-9-]+$/.test(profile.id)) {
    throw new Error(`Invalid university id: ${String(profile.id)}`);
  }
  assertHttpsUrl(profile.brightspaceOrigin, "brightspaceOrigin");
  assertHttpsUrl(profile.portalUrl, "portalUrl");
  if (profile.lms) assertHttpsUrl(profile.lms.origin, "lms.origin");
  if (profile.sis) {
    assertHttpsUrl(profile.sis.origin, "sis.origin");
    assertHttpsUrl(profile.sis.ssoEntryUrl, "sis.ssoEntryUrl");
  }
  if (profile.audit) {
    assertHttpsUrl(profile.audit.origin, "audit.origin");
    assertHttpsUrl(profile.audit.dashboardUrl, "audit.dashboardUrl");
  }
  BUILTIN_UNIVERSITIES[profile.id] = profile;
}

export function getUniversity(id: UniversityId = "carleton"): UniversityProfile {
  return (Object.hasOwn(BUILTIN_UNIVERSITIES, id) ? BUILTIN_UNIVERSITIES[id] : undefined) ?? BUILTIN_UNIVERSITIES.carleton!;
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
        exams: Boolean(u.sis?.examListProc),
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

export function isBannerHomeUrl(url: string, universityId: UniversityId): boolean {
  try {
    const uni = getUniversity(universityId);
    if (!uni.sis) return false;
    const parsed = new URL(url);
    const base = uni.sis.basePath.replace(/\/+$/, "");
    const inBasePath = parsed.pathname === base || parsed.pathname.startsWith(`${base}/`);
    const isAuthOrLogout =
      /logout|twbkwbis\.p_(?:www|val)login/i.test(parsed.pathname) ||
      /wsignout1\.0|(?:^|[?&])wa=wsignout/i.test(parsed.search);
    return parsed.protocol === "https:" && parsed.origin === uni.sis.origin && inBasePath && !isAuthOrLogout;
  } catch {
    return false;
  }
}
