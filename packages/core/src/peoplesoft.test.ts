import { describe, expect, it } from "vitest";
import type { CourseId } from "@hayzen/contracts";
import { computeCgpaSummary } from "./cgpa.js";
import {
  buildPeopleSoftPostback,
  findPeopleSoftAction,
  isPeopleSoftNotAuthorized,
  isPeopleSoftSessionExpired,
  parsePeopleSoftAcademicRequirements,
  parsePeopleSoftClassSchedule,
  parsePeopleSoftCourseHistory,
  parsePeopleSoftDate,
  parsePeopleSoftExamSchedule,
  parsePeopleSoftForm,
  parsePeopleSoftStudentCenterHolds,
  parsePeopleSoftTerm,
  parsePeopleSoftTermOptions,
  rankPeopleSoftTerms,
} from "./peoplesoft.js";
import { getUniversity, isSisHomeUrl, registerUniversity, sisEntryUrl } from "./universities.js";
import { isPlatformSignInCompleteUrl, isSsoBouncePath, isSsoLogoutUrl } from "./sso.js";

// Synthetic fixtures shaped like uoCampus (PeopleSoft 9.2) server HTML: single-quoted attributes,
// field ids `FIELD$row`, layout tables, `<br />\r` inside cells. No real student data.

const ORIGIN = "https://www.uocampus.uottawa.ca";
const BASE = "/psc/csprpr9www/EMPLOYEE/SA/c/";
const span = (id: string, text: string) =>
  `<DIV    id='win0div${id}'><span  class='PSEDITBOX_DISPONLY' id='${id}' >${text}</span>\n</DIV>`;
const statusIcon = (id: string, alt: string) =>
  `<DIV    id='win0div${id}'><div  style="min-width:20px; " >\n<!-- Begin HTML Area Name Undisclosed -->\n<img src="/cs/x.gif" alt="${alt}">\n<!-- End HTML Area -->\n</div>\n</DIV>`;

const form = (
  component: string,
  inner: string,
  state = "3",
) => `<html><head><title>Page</title></head><body>
<form id='${component}' name='win0' method='post' action="${ORIGIN}${BASE}SA_LEARNER_SERVICES.${component}.GBL"  autocomplete='off' class='PSForm'>
<input type='hidden' name='ICType' id='ICType' value='Panel' />
<input type='hidden' name='ICStateNum' id='ICStateNum' value='${state}' />
<input type='hidden' name='ICAction' id='ICAction' value='None' />
<input type='hidden' name='ICSID' id='ICSID' value='c2lk&amp;=' />
<input type='hidden' name='__proto__' value='x' />
<table role='presentation'><tr><td>${inner}</td></tr></table>
</form></body></html>`;

const termGrid = (labelField: string, labels: string[]) =>
  form(
    "SSR_SSENRL_LIST",
    labels
      .map(
        (
          l,
          i,
        ) => `<tr><td><input class='PSRADIOBUTTON' type='radio' name='SSR_DUMMY_RECV1$sels$0' id='SSR_DUMMY_RECV1$sels$${i}$$0' tabindex='9${i}' value='${i}' title="Select this row"/></td>
<td>${span(`${labelField}$${i}`, l)}</td><td>${span(`CAREER$${i}`, "Undergraduate")}</td></tr>`,
      )
      .join("\n") +
      `<input type='button' name='DERIVED_SSS_SCT_SSR_PB_GO' id='DERIVED_SSS_SCT_SSR_PB_GO' tabindex='241' value='Continue'  class='PSPUSHBUTTON' onclick="submitAction_win0(document.win0,this.id,event);" />`,
  );

const meetingRow = (
  r: number,
  m: {
    nbr?: string;
    sec?: string;
    comp?: string;
    sched: string;
    loc: string;
    instr: string;
    dates: string;
  },
) => `<tr>
<td>${span(`DERIVED_CLS_DTL_CLASS_NBR$${r}`, m.nbr ?? "&nbsp;")}</td>
<td>${span(`MTG_SECTION$${r}`, m.sec ?? "&nbsp;")}</td>
<td>${span(`MTG_COMP$${r}`, m.comp ?? "&nbsp;")}</td>
<td>${span(`MTG_SCHED$${r}`, m.sched)}</td>
<td>${span(`MTG_LOC$${r}`, m.loc)}</td>
<td>${span(`DERIVED_CLS_DTL_SSR_INSTR_LONG$${r}`, m.instr)}</td>
<td>${span(`MTG_DATES$${r}`, m.dates)}</td></tr>`;

const course = (k: number, title: string, status: string, rows: string) => `
<DIV    id='win0divDERIVED_REGFRM1_DESCR20$${k}'><table cellpadding='2' cellspacing='0' cols='1'  class='PSGROUPBOXWBO'  width='583'>
<tr><td class='PAGROUPDIVIDER'  align='left'>${title}</td></tr>
<tr><td><table class='PSLEVEL1GRIDNBO'><tr><td>${span(`STATUS$${k}`, status)}</td><td>${span(`DERIVED_REGFRM1_UNT_TAKEN$${k}`, "3.00")}</td></tr></table>
<table class='PSLEVEL3GRID'>${rows}</table></td></tr></table></DIV>`;

const SCHEDULE = form(
  "SSR_SSENRL_LIST",
  `${span("DERIVED_REGFRM1_SSR_STDNTKEY_DESCR$11$", "2026 Fall Term | Undergraduate | University of Ottawa")}
${course(
  0,
  "ABC 1001 - INTRODUCTION TO EXAMPLES",
  "Enrolled",
  meetingRow(0, {
    nbr: "1111",
    sec: "A00",
    comp: "Lecture",
    sched: "MoWe 10:00AM - 11:20AM",
    loc: "1 Example St (EXM) 101",
    instr: "Pat Example<br />\rSam Sample",
    dates: "09/09/2026 - 12/09/2026",
  }) +
    meetingRow(1, {
      sched: "Fr 1:00PM - 2:20PM",
      loc: "1 Example St (EXM) 101",
      instr: "Pat Example",
      dates: "09/09/2026 - 12/09/2026",
    }) +
    meetingRow(2, {
      nbr: "1112",
      sec: "A01",
      comp: "Discussion",
      sched: "Th 7:00PM - 8:20PM",
      loc: "TBA",
      instr: "Staff",
      dates: "09/09/2026 - 12/09/2026",
    }) +
    meetingRow(3, {
      nbr: "1113",
      sec: "A02",
      comp: "Laboratory",
      sched: "TBA",
      loc: "TBA",
      instr: "Staff",
      dates: "09/09/2026 - 12/09/2026",
    }),
)}
${course(
  1,
  "XYZ 2002 - DROPPED THING",
  "Dropped",
  meetingRow(4, {
    nbr: "2222",
    sec: "B00",
    comp: "Lecture",
    sched: "Tu 8:30AM - 9:50AM",
    loc: "2 Sample Ave (SMP) 5",
    instr: "Lee Example",
    dates: "09/09/2026 - 12/09/2026",
  }),
)}`,
  "4",
);

const examRow = (
  r: number,
  cls: string,
  desc: string,
  type: string,
  date: string,
  time: string,
  room: string,
) => `<tr>
<td>${span(`CLASS_NAME$${r}`, cls)}</td><td>${span(`DERIVED_REGFRM1_DESCR45$${r}`, desc)}</td>
<td>${span(`EXAM_TYPE1$${r}`, type)}</td><td>${span(`UO_SSEXMSCH1_VW_EXAM_DT$${r}`, date)}</td>
<td>${span(`DERIVED_REGFRM1_SSR_MTG_SCHED_LONG$${r}`, time)}</td><td>${span(`DERIVED_REGFRM1_SSR_MTG_LOC_LONG$${r}`, room)}</td></tr>`;

const EXAMS = form(
  "SSR_SSENRL_EXAM_L",
  `${span("DERIVED_REGFRM1_SSR_STDNTKEY_DESCR$11$", "2026 Fall Term | University of Ottawa")}
<table>
${examRow(0, "ABC 1001-A00<br />\r (1111)", "INTRODUCTION TO EXAMPLES (Lecture)", "Mid-term", "10/21/2026", "5:30PM - 6:50PM", "N/A")}
${examRow(1, "ABC 1001-A00<br />\r (1111)", "INTRODUCTION TO EXAMPLES (Lecture)", "Final", "12/14/2026", "9:00AM - 12:00PM", "1 Example St (EXM) 1")}
${examRow(2, "ABC 1001-A00<br />\r (1111)", "INTRODUCTION TO EXAMPLES (Lecture)", "Final", "12/14/2026", "9:00AM - 12:00PM", "1 Example St (EXM) 2")}
${examRow(3, "XYZ 2002-B00<br />\r (2222)", "OTHER EXAMPLE (Lecture)", "Final", "12/19/2026", "2:00PM - 4:00PM", "2 Sample Ave (GYM) A<br />\r2 Sample Ave (GYM) B")}
${examRow(4, "XYZ 2002-B00<br />\r (2222)", "OTHER EXAMPLE (Lecture)", "Final", "not a date", "2:00PM - 4:00PM", "N/A")}
</table>`,
);

const historyRow = (
  r: number,
  code: string,
  title: string,
  term: string,
  grade: string,
  units: string,
  status: string,
  repeat = "&nbsp;",
) => `<tr>
<td>${span(`CRSE_NAME$${r}`, code)}</td>
<td><DIV    id='win0divCRSE_LINK$${r}'><span id='CRSE_LINK$span$${r}' class='PSHYPERLINK'><a name='CRSE_LINK$${r}' id='CRSE_LINK$${r}' href="javascript:submitAction_win0(document.win0,'CRSE_LINK$${r}');" class='PSHYPERLINK' >${title}</a></span></DIV></td>
<td>${span(`CRSE_TERM$${r}`, term)}</td>
<td><DIV    id='win0divDERIVED_SSS_HST_SSR_GRADE_LONG$${r}'><div  style="min-width:39px; " >
<!-- Begin HTML Area Name Undisclosed -->
<div class="ps_box-edit psc_disabled"><div class="ps_box-label"><span class="ps-label">${grade}</span></div></div>
<!-- End HTML Area -->
</div>
</DIV></td>
<td>${span(`CRSE_UNITS$${r}`, units)}</td>
<td>${statusIcon(`CRSE_STATUS$${r}`, status)}</td>
<td>${span(`DERIVED_SSS_HST_DESCR45$${r}`, repeat)}</td></tr>`;

const HISTORY = form(
  "SSS_MY_CRSEHIST",
  `<table>
${historyRow(0, "ABC 1001", "INTRODUCTION TO EXAMPLES", "2027 Winter Term", "", "3.00", "In Progress")}
${historyRow(1, "ABC 1002", "MORE EXAMPLES", "2025 Fall Term", "A+", "3.00", "Taken")}
${historyRow(2, "ABC 1003", "FAILED THEN PASSED", "2025 Fall Term", "F", "3.00", "Taken", "R - Repeat - Prior attempt")}
${historyRow(3, "ABC 1003", "FAILED THEN PASSED", "2026 Winter Term", "C", "3.00", "Taken", "P - Repeat - 2nd attempt")}
${historyRow(4, "ABC 1004", "INCOMPLETE ONE", "2026 Winter Term", "EIN", "3.00", "Taken")}
${historyRow(5, "ABC 1005", "BARELY FAILED", "2026 Spring/Summer Term", "E", "3.00", "Taken")}
${historyRow(6, "ABC 1006", "PASS OR FAIL", "2026 Spring/Summer Term", "S", "", "Taken")}
${historyRow(7, "ABC 1007", "LOWEST PASS", "2026 Spring/Summer Term", "D", "3.00", "Taken")}
</table>`,
);

const studentCenter = (holdsBox: string) =>
  form(
    "SSS_STUDENT_CENTER",
    `<DIV    id='win0divDERIVED_SSS_SCL_LS_PORT_HOLDS_LINKGP'><a class='PSHYPERLINK PTCOLLAPSE_ARROW' name='DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK' id='DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK' href="javascript:submitAction_win0(document.win0,'DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK');"><img src='/cs/p.png' alt='Holds Collapsible section' /></a>&nbsp;Holds&nbsp;</DIV>
<table border='0' id='ACE_DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK'><tr><td class='PSLEVEL1GRIDCOLUMNHDR'>Description</td></tr>${holdsBox}</table>
<DIV    id='win0divDERIVED_SSS_SCL_LS_PORT_TODO_LINK'><a id='DERIVED_SSS_SCL_LS_PORT_TODO_LINK'>To Do List</a></DIV>
${span("DERIVED_SSS_SCL_DESCR2$95$", "No To Do's.")}`,
  );

const section = (box: 1 | 3, n: number, title: string, expanded: boolean) =>
  `<DIV    id='win0divDERIVED_SAA_DPR_GROUPBOX${box}GP$${n}'><a class='PSHYPERLINK ${expanded ? "PTCOLLAPSE_ARROW" : "PTEXPAND_ARROW"}' title='${expanded ? "Collapse" : "Expand"} section ${title}' name='DERIVED_SAA_DPR_GROUPBOX${box}$${n}' id='DERIVED_SAA_DPR_GROUPBOX${box}$${n}' href="javascript:submitAction_win0(document.win0,'DERIVED_SAA_DPR_GROUPBOX${box}$${n}');"><img alt='${title} Collapsible section' /></a>&nbsp;${title}&nbsp;</DIV>`;
const status = (satisfied: boolean, text: string) =>
  `<DIV    id='win0divDERIVED_SAA_DPR_SAA_DESCRLONG_01$1'><div>\n<!-- Begin HTML Area Name Undisclosed -->\n<p><span class=PSLONGEDITBOX><strong>${satisfied ? "Satisfied" : "Not Satisfied"}: &nbsp;&nbsp;</strong>${text}</span></p>\n<!-- End HTML Area -->\n</div></DIV>`;
const units = (req: number, taken: number) =>
  `<span class=PSLONGEDITBOX><ul><LI>Units:  ${req.toFixed(2)} required, ${taken.toFixed(2)} taken, ${(req - taken).toFixed(2)} needed</ul></span>`;
const reqCourse = (r: number, code: string, u: string, alt = "") =>
  `<tr><td><DIV    id='win0divCRSE_NAME$${r}'><span id='CRSE_NAME$span$${r}'  class='PSHYPERLINKDISABLED' >${code}</span></DIV></td>
<td>${span(`CRSE_UNITS$${r}`, u)}</td><td>${alt ? statusIcon(`CRSE_STAT$${r}`, alt) : `<DIV id='win0divCRSE_STAT$${r}'></DIV>`}</td></tr>`;

const REQUIREMENTS = form(
  "SAA_SS_DPR_ADB",
  `<input type='button' name='DERIVED_SAA_DPR_SSS_EXPAND_ALL' id='DERIVED_SAA_DPR_SSS_EXPAND_ALL' value='Expand All' class='PSPUSHBUTTON' onclick="submitAction_win0(document.win0,this.id,event);" />
${span("SAA_ADB_REPORT_SAA_RPT_DTTM_STAMP", "11/21/2026  4:11AM")}
${section(1, 0, "Disclaimers (#90001)", true)}
${section(1, 1, "Major - Examples - Compulsory Courses (#90002)", true)}
${status(false, "Satisfy the following requirements.")}${units(18, 9)}
${section(3, 0, "1000-level (Major - Examples)", true)}
${status(true, "Satisfy the requirement at the 1000 level")}${units(6, 6)}
<table>${reqCourse(1, "ABC 1002", "3.00", "Taken")}${reqCourse(2, "ABC 1003", "3.00", "Taken")}</table>
${section(3, 1, "2000-level (Major - Examples)", true)}
${status(false, "Satisfy the requirement at the 2000 level")}${units(6, 3)}
<table>${reqCourse(3, "ABC 2001", "3.00", "In Progress")}${reqCourse(4, "ABC 2002", "3.00")}</table>
${section(3, 2, "3000-level (Major - Examples)", true)}
${status(false, "Satisfy the requirement at the 3000 level")}${units(6, 0)}
<table>${reqCourse(5, "ABC 3001", "3.00", "Not Taken")}${reqCourse(6, "XYZ 3002", "3,00", "Planned")}${reqCourse(7, "XYZ 3003", "3.00", "Incomplete")}</table>
${section(1, 2, "Elective Courses (#90003)", true)}
${status(true, "Satisfy the following requirements.")}${units(6, 6)}
${section(3, 3, "Elective Courses", true)}
${status(true, "Satisfy the requirements at any level")}${units(6, 6)}
${section(1, 3, "Advisement Report Summary (#90004)", true)}
${section(3, 4, "Total Units Summary - 120 units", true)}
${status(false, "You must complete the required units in order to complete your degree.")}${units(120, 45)}`,
);

describe("PeopleSoft terms and postbacks", () => {
  it("parses term labels into sortable uOttawa-style codes", () => {
    expect(parsePeopleSoftTerm("2026 Fall Term")).toEqual({
      season: "fall",
      year: 2026,
      code: "20269",
      label: "Fall 2026",
    });
    expect(parsePeopleSoftTerm("2027 Winter Term")?.code).toBe("20271");
    expect(parsePeopleSoftTerm("2026 Spring/Summer Term")).toMatchObject({
      code: "20265",
      label: "Spring/Summer 2026",
    });
    expect(parsePeopleSoftTerm("Session d'automne 2026")?.code).toBe("20269");
    expect(parsePeopleSoftTerm("Hiver 2027")?.code).toBe("20271");
    expect(parsePeopleSoftTerm("Undergraduate")).toBeNull();
  });

  it("reads the term grid and ranks the current term first, then upcoming, then past", () => {
    const html = termGrid("TERM_CAR", [
      "2026 Spring/Summer Term",
      "2027 Winter Term",
      "2026 Fall Term",
      "Mystery",
    ]);
    const options = parsePeopleSoftTermOptions(html);
    expect(options.map((o) => [o.radioName, o.value, o.label])).toEqual([
      ["SSR_DUMMY_RECV1$sels$0", "0", "2026 Spring/Summer Term"],
      ["SSR_DUMMY_RECV1$sels$0", "1", "2027 Winter Term"],
      ["SSR_DUMMY_RECV1$sels$0", "2", "2026 Fall Term"],
      ["SSR_DUMMY_RECV1$sels$0", "3", "Mystery"],
    ]);
    const at = (iso: string) => rankPeopleSoftTerms(options, new Date(iso)).map((o) => o.label);
    expect(at("2026-12-12T12:00:00")).toEqual([
      "2026 Fall Term",
      "2027 Winter Term",
      "2026 Spring/Summer Term",
      "Mystery",
    ]);
    // Between terms nothing is current: the next term comes first.
    expect(at("2026-08-31T12:00:00")[0]).toBe("2026 Spring/Summer Term");
    expect(at("2027-06-01T12:00:00")[0]).toBe("2027 Winter Term");
    // Exam grids label their terms with TERM_VAL.
    expect(parsePeopleSoftTermOptions(termGrid("TERM_VAL", ["2026 Fall Term"]))[0]?.label).toBe(
      "2026 Fall Term",
    );
  });

  it("posts the page's own hidden state back with the chosen action", () => {
    const html = termGrid("TERM_CAR", ["2026 Fall Term"]);
    const parsed = parsePeopleSoftForm(html)!;
    expect(parsed.action).toBe(`${ORIGIN}${BASE}SA_LEARNER_SERVICES.SSR_SSENRL_LIST.GBL`);
    expect(parsed.hiddenFields.ICSID).toBe("c2lk&=");
    expect(Object.hasOwn(parsed.hiddenFields, "__proto__")).toBe(false);
    const action = findPeopleSoftAction(html, "SSR_PB_GO");
    expect(action).toBe("DERIVED_SSS_SCT_SSR_PB_GO");
    const body = new URLSearchParams(
      buildPeopleSoftPostback(parsed, action!, { SSR_DUMMY_RECV1$sels$0: "0" }),
    );
    expect(body.get("ICAction")).toBe("DERIVED_SSS_SCT_SSR_PB_GO");
    expect(body.get("ICStateNum")).toBe("3");
    expect(body.get("SSR_DUMMY_RECV1$sels$0")).toBe("0");
    expect(findPeopleSoftAction(html, "_EXPAND_ALL")).toBeNull();
  });

  it("parses PeopleSoft dates without guessing day-first unless it must", () => {
    expect(parsePeopleSoftDate("09/09/2026")).toBe("2026-09-09");
    expect(parsePeopleSoftDate("12/14/2026")).toBe("2026-12-14");
    expect(parsePeopleSoftDate("25/12/2026")).toBe("2026-12-25");
    expect(parsePeopleSoftDate("2026/12/14")).toBe("2026-12-14");
    expect(parsePeopleSoftDate("02/30/2026")).toBeUndefined();
  });

  it("tells a sign-in page or timeout from a real component", () => {
    expect(isPeopleSoftSessionExpired(SCHEDULE)).toBe(false);
    expect(isPeopleSoftSessionExpired(REQUIREMENTS)).toBe(false);
    expect(
      isPeopleSoftSessionExpired(
        `<form name="login"><input type="text" name="userid" /><input type="password" name="pwd" /></form>`,
      ),
    ).toBe(true);
    expect(isPeopleSoftSessionExpired(`<p>Your session has timed out.</p>`)).toBe(true);
    expect(isPeopleSoftNotAuthorized(`<span>You are not authorized for this page.</span>`)).toBe(
      true,
    );
    expect(isPeopleSoftNotAuthorized(SCHEDULE)).toBe(false);
  });
});

describe("PeopleSoft class schedule", () => {
  it("builds meetings per day, continues blank class rows and skips dropped classes and TBA slots", () => {
    const { term, courses } = parsePeopleSoftClassSchedule(
      SCHEDULE,
      (code) => `course_${code.replace(" ", "")}` as CourseId,
    );
    expect(term?.label).toBe("Fall 2026");
    expect(courses.map((c) => [c.courseCode, c.status])).toEqual([["ABC 1001", "Enrolled"]]);
    const meetings = courses[0]!.meetings;
    expect(
      meetings.map((m) => `${m.id} ${m.kind} ${m.section} ${m.day} ${m.startTime}-${m.endTime}`),
    ).toEqual([
      "mtg_1111_Mon_1000 Lecture A00 Mon 10:00-11:20",
      "mtg_1111_Wed_1000 Lecture A00 Wed 10:00-11:20",
      "mtg_1111_Fri_1300 Lecture A00 Fri 13:00-14:20",
      "mtg_1112_Thu_1900 Tutorial A01 Thu 19:00-20:20",
    ]);
    expect(meetings[0]).toMatchObject({
      courseId: "course_ABC1001",
      crn: "1111",
      instructor: "Pat Example, Sam Sample",
      location: "1 Example St (EXM) 101",
      startDate: "2026-09-09",
      endDate: "2026-12-09",
    });
    expect(meetings[3]!.location).toBeUndefined();
    expect(meetings[3]!.instructor).toBeUndefined();
  });
});

describe("PeopleSoft exam schedule", () => {
  it("merges split rooms, keeps midterms, and reads section and class number", () => {
    const exams = parsePeopleSoftExamSchedule(EXAMS, {
      sourceId: "src_x" as never,
      courseIdLookup: (c) => (c === "ABC 1001" ? ("course_abc" as CourseId) : undefined),
    });
    expect(
      exams.map(
        (e) =>
          `${e.courseCode}-${e.section} ${e.examType} ${e.date} ${e.startTime} ${e.delivery} ${e.location ?? "-"}`,
      ),
    ).toEqual([
      "ABC 1001-A00 Midterm 2026-10-21 17:30 tba -",
      "ABC 1001-A00 Final 2026-12-14 09:00 in_person 1 Example St (EXM) 1, 1 Example St (EXM) 2",
      "XYZ 2002-B00 Final 2026-12-19 14:00 in_person 2 Sample Ave (GYM) A, 2 Sample Ave (GYM) B",
    ]);
    expect(exams[1]).toMatchObject({
      id: "exam_20269_ABC1001A00_2026-12-14_0900",
      courseId: "course_abc",
      crn: "1111",
      termCode: "20269",
      title: "INTRODUCTION TO EXAMPLES",
      sourceIds: ["src_x"],
    });
    expect(exams[2]!.courseId).toBeUndefined();
  });
});

describe("PeopleSoft exam schedule edge cases", () => {
  it("does not crash on an over-long section and merges its split rooms", () => {
    const long = "A".repeat(30);
    const html = form(
      "SSR_SSENRL_EXAM_L",
      `<table>${examRow(0, `ABC 1001-${long}<br />\r (1111)`, "X (Lecture)", "Final", "12/14/2026", "9:00AM - 12:00PM", "Room 1")}
${examRow(1, `ABC 1001-${long}<br />\r (1111)`, "X (Lecture)", "Final", "12/14/2026", "9:00AM - 12:00PM", "Room 2")}</table>`,
    );
    const exams = parsePeopleSoftExamSchedule(html);
    expect(exams).toHaveLength(1);
    expect(exams[0]!.section).toHaveLength(24);
    expect(exams[0]!.location).toBe("Room 1, Room 2");
  });
});

describe("PeopleSoft course history", () => {
  const uo = getUniversity("uottawa");
  const rules = {
    gradePoints: uo.gradePoints,
    failingGrades: uo.failingGrades!,
    zeroPointGrades: uo.zeroPointGrades!,
  };

  it("drops prior repeat attempts from GPA and credit, counts EIN at 0, and skips courses in progress", () => {
    const rows = parsePeopleSoftCourseHistory(HISTORY, rules);
    expect(
      rows.map(
        (r) =>
          `${r.courseCode} ${r.termCode} ${r.finalGrade} ${r.gpaHours}/${r.qualityPoints}/${r.earnedCredits}`,
      ),
    ).toEqual([
      "ABC 1002 20259 A+ 3/30/3",
      "ABC 1003 20259 F 0/0/0",
      "ABC 1003 20261 C 3/12/3",
      "ABC 1004 20261 EIN 3/0/0",
      "ABC 1005 20265 E 3/3/0",
      "ABC 1006 20265 S 0/0/0",
      "ABC 1007 20265 D 3/6/3",
    ]);
    expect(rows[0]).toMatchObject({
      termLabel: "Fall 2025",
      title: "MORE EXAMPLES",
      attemptedCredits: 3,
    });
    const cgpa = computeCgpaSummary(rows, "uottawa");
    expect(cgpa.cumulativeGpa).toBe(3.4); // (30 + 12 + 0 + 3 + 6) points / 15 hours
    expect(cgpa.totalEarnedCredits).toBe(9);
  });

  it("gives S units credit when the grade carries units", () => {
    const html = form(
      "SSS_MY_CRSEHIST",
      historyRow(0, "ABC 1006", "PASS OR FAIL", "2026 Winter Term", "S", "3.00", "Taken"),
    );
    expect(parsePeopleSoftCourseHistory(html, rules)[0]).toMatchObject({
      gpaHours: 0,
      earnedCredits: 3,
    });
  });
});

describe("PeopleSoft Student Center holds", () => {
  it("returns [] for No Holds, the listed holds otherwise, and null when the box is missing", () => {
    expect(
      parsePeopleSoftStudentCenterHolds(
        studentCenter(`<tr><td>${span("DERIVED_SSS_SCL_DESCR1$94$", "No Holds.")}</td></tr>`),
      ),
    ).toEqual([]);
    const holds = parsePeopleSoftStudentCenterHolds(
      studentCenter(
        `<tr><td><span class='PSEDITBOX_DISPONLY'>Library Fine</span></td></tr><tr><td><span class='PSEDITBOX_DISPONLY'>Tuition Balance</span></td></tr>
<tr><td><a class='PSHYPERLINK'>details</a></td></tr>`,
      ),
    );
    expect(holds?.map((h) => h.holdType)).toEqual(["Library Fine", "Tuition Balance"]);
    expect(holds?.[0]?.id).toBe("ps_hold_0_library_fine");
    expect(parsePeopleSoftStudentCenterHolds(SCHEDULE)).toBeNull();
  });

  it("keeps existing holds (null) when the box cannot be read rather than clearing them", () => {
    // A box with only navigation links has no hold rows to trust.
    expect(
      parsePeopleSoftStudentCenterHolds(
        studentCenter(`<tr><td><a class='PSHYPERLINK'>details</a></td></tr>`),
      ),
    ).toBeNull();
    const link = `<a id='DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK'>Holds</a>`;
    const todo = `<DIV id='win0divDERIVED_SSS_SCL_LS_PORT_TODO_LINK'><a id='DERIVED_SSS_SCL_LS_PORT_TODO_LINK'>To Do List</a></DIV>`;
    const hold = `<span class='PSEDITBOX_DISPONLY'>Library Fine</span>`;
    // Older layout without the grid table: the Holds-to-To Do cut works only in that order.
    expect(
      parsePeopleSoftStudentCenterHolds(form("SSS_STUDENT_CENTER", `${link}${hold}${todo}`))?.map(
        (h) => h.holdType,
      ),
    ).toEqual(["Library Fine"]);
    expect(
      parsePeopleSoftStudentCenterHolds(form("SSS_STUDENT_CENTER", `${todo}${hold}${link}`)),
    ).toBeNull();
    expect(
      parsePeopleSoftStudentCenterHolds(form("SSS_STUDENT_CENTER", `${link}${hold}`)),
    ).toBeNull();
  });
});

describe("PeopleSoft academic requirements", () => {
  it("lists leaf requirements under their group with units and the courses still open", () => {
    const audit = parsePeopleSoftAcademicRequirements(REQUIREMENTS, "src_audit" as never);
    expect(audit.runDate).toBe("2026-11-21");
    expect(audit).toMatchObject({ earnedCredits: 45, requiredCredits: 120, sourceId: "src_audit" });
    expect(
      audit.requirements.map((r) => [
        r.title,
        r.status,
        r.earnedCredits,
        r.requiredCredits,
        r.remainingCourses,
      ]),
    ).toEqual([
      ["Major - Examples - Compulsory Courses · 1000-level", "complete", 6, 6, []],
      ["Major - Examples - Compulsory Courses · 2000-level", "in_progress", 3, 6, ["ABC 2002"]],
      [
        "Major - Examples - Compulsory Courses · 3000-level",
        "incomplete",
        0,
        6,
        ["ABC 3001", "XYZ 3002", "XYZ 3003"],
      ],
      ["Elective Courses", "complete", 6, 6, []],
      ["Advisement Report Summary · Total Units Summary - 120 units", "incomplete", 45, 120, []],
    ]);
    expect(audit.requirements[1]!.summary).toBe("Satisfy the requirement at the 2000 level");
  });
});

describe("PeopleSoft manifest validation", () => {
  it("rejects component names that could leave the component base", () => {
    const uo = getUniversity("uottawa");
    const sis = uo.sis!;
    if (sis.driver !== "peoplesoft_cs") throw new Error("expected PeopleSoft");
    for (const bad of ["../../logout", "a/b.GBL", "?cmd=logout", ""]) {
      expect(() =>
        registerUniversity({ ...uo, id: "test-ps-bad", sis: { ...sis, courseHistory: bad } }),
      ).toThrow(/component name/);
    }
    const { studentCenter: _omit, ...withoutCenter } = sis;
    expect(() =>
      registerUniversity({ ...uo, id: "test-ps-bad", sis: withoutCenter as never }),
    ).toThrow(/component name/);
    expect(() =>
      registerUniversity({ ...uo, id: "test-ps-bad", sis: { ...sis, origin: `${sis.origin}/` } }),
    ).toThrow(/bare origin/);
    expect(getUniversity("test-ps-bad" as never).id).toBe("carleton");
  });
});

describe("uOttawa manifest", () => {
  it("signs in through uoCampus and treats its SAML landing script as a hop, never logout", () => {
    const uo = getUniversity("uottawa");
    expect(sisEntryUrl(uo)).toBe(`${ORIGIN}${BASE}SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL`);
    expect(
      isSisHomeUrl(`${ORIGIN}${BASE}SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL`, "uottawa"),
    ).toBe(true);
    expect(isSisHomeUrl(`${ORIGIN}/psp/csprpr9www/?cmd=login`, "uottawa")).toBe(false);
    expect(isSisHomeUrl(`${ORIGIN}${BASE}X.GBL?cmd=logout`, "uottawa")).toBe(false);
    expect(
      isPlatformSignInCompleteUrl(
        `${ORIGIN}${BASE}SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL`,
        "uottawa",
        "banner_sis",
      ),
    ).toBe(true);
    expect(
      isSsoBouncePath(
        `${ORIGIN}/psc/csprpr9www/EMPLOYEE/SA/s/WEBLIB_PTBR.ISCRIPT1.FieldFormula.IScript_StartPage`,
      ),
    ).toBe(true);
    expect(isSsoLogoutUrl(`${ORIGIN}/psp/csprpr9www/EMPLOYEE/SA/?cmd=logout`)).toBe(true);
    // PeopleSoft's own sign-in form is a bounce on every slot, including the degree audit.
    expect(isSsoBouncePath(`${ORIGIN}/psp/csprpr9www/?cmd=login&languageCd=ENG`)).toBe(true);
    const ar = `${ORIGIN}${BASE}SA_LEARNER_SERVICES.SAA_SS_DPR_ADB.GBL`;
    expect(isPlatformSignInCompleteUrl(ar, "uottawa", "uachieve_audit")).toBe(true);
    expect(
      isPlatformSignInCompleteUrl(
        `${ORIGIN}/psp/csprpr9www/?cmd=login`,
        "uottawa",
        "uachieve_audit",
      ),
    ).toBe(false);
    expect(
      isPlatformSignInCompleteUrl(
        `${ORIGIN}/psc/csprpr9www/EMPLOYEE/SA/s/WEBLIB_PTBR.ISCRIPT1.FieldFormula.IScript_StartPage`,
        "uottawa",
        "uachieve_audit",
      ),
    ).toBe(false);
    // Carleton keeps its Banner behaviour.
    expect(sisEntryUrl(getUniversity("carleton"))).toBe(
      "https://ssoman.carleton.ca/ssomanager/c/SSB",
    );
  });
});

describe("parsePeopleSoftClassSchedule on hostile input", () => {
  it("stays linear on many unclosed group headers", { timeout: 2_000 }, () => {
    const html = '<td class="PAGROUPDIVIDER">'.repeat(100_000);
    expect(parsePeopleSoftClassSchedule(html, (code) => code as CourseId).courses).toEqual([]);
  });

  it("stays linear on many unclosed td tags", { timeout: 2_000 }, () => {
    const html = "<td".repeat(100_000);
    expect(parsePeopleSoftClassSchedule(html, (code) => code as CourseId).courses).toEqual([]);
  });
});
