export const REPO = "omaribrahim6/hayzen";
export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const CONTRIBUTING_URL = `${REPO_URL}/blob/main/CONTRIBUTING.md`;
export const UNIVERSITIES_GUIDE_URL = `${REPO_URL}/blob/main/CONTRIBUTING-UNIVERSITIES.md`;
export const SECURITY_URL = `${REPO_URL}/blob/main/SECURITY.md`;
export const USER_GUIDE_URL = `${REPO_URL}/blob/main/docs/user/README.md`;
export const THEMES_GUIDE_URL = `${REPO_URL}/blob/main/docs/user/themes.md`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

/** Universities with a built-in manifest in packages/core/src/universities.ts. */
export const UNIVERSITIES = [
  {
    id: "carleton",
    name: "Carleton University",
    systems: ["Brightspace", "Carleton Central", "myAudit"],
    note: "One MyCarletonOne sign-in covers all three.",
  },
  {
    id: "uottawa",
    name: "University of Ottawa",
    systems: ["Brightspace", "uoCampus", "Academic Requirements"],
    note: "One uOttawa Microsoft sign-in covers all three.",
  },
] as const;
