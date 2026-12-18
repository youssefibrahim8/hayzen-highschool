import { describe, expect, it } from "vitest";
import {
  isBannerSessionExpired,
  parseBannerDetailSchedule,
  parseBannerFinalGrades,
  parseBannerHolds,
  parseBannerMetaRefresh,
  parseBannerTermForm,
  parseBannerTermOptions,
  parseCarletonExamSchedule,
  parseUAchieveAuditHtml,
  rankBannerTermOptions,
} from "./banner.js";
import { computeCgpaSummary, findFreeStudySlots, simulateCgpa } from "./cgpa.js";
import { listUniversitySummaries } from "./universities.js";

describe("Banner SSB & Carleton parsers", () => {
  it("parses term selector options", () => {
    const html = `<select name="term_in"><option value="202710">Winter 2027</option><option value="202630">Fall 2026</option></select>`;
    expect(parseBannerTermOptions(html)).toEqual([
      { code: "202710", label: "Winter 2027" },
      { code: "202630", label: "Fall 2026" },
    ]);
  });

  it("parses Banner detailed schedule into structured courses and expanded weekly meetings", () => {
    const html = `
      <table class="datadisplaytable">
        <tr><th class="ddtitle">Programming and Data Management - ECOR 1031 - A</th></tr>
        <tr><th class="ddlabel">Associated Term:</th><td class="dddefault">Fall 2026</td></tr>
        <tr><th class="ddlabel">CRN:</th><td class="dddefault">31467</td></tr>
        <tr><th class="ddlabel">Status:</th><td class="dddefault">Registered</td></tr>
        <tr><th class="ddlabel">Assigned Instructor:</th><td class="dddefault">Prof. Example</td></tr>
        <tr><th class="ddlabel">Credits:</th><td class="dddefault">0.500</td></tr>
      </table>
      <table class="datadisplaytable">
        <caption>Scheduled Meeting Times</caption>
        <tr><th>Type</th><th>Time</th><th>Days</th><th>Where</th><th>Date Range</th><th>Schedule Type</th><th>Instructors</th></tr>
        <tr><td>Class</td><td>4:35 pm - 5:55 pm</td><td>TR</td><td>Southam Hall KM-TH</td><td>Sep 09, 2026 - Dec 11, 2026</td><td>Lecture</td><td>Prof. Example (P)</td></tr>
      </table>
    `;
    const parsed = parseBannerDetailSchedule(html);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.courseCode).toBe("ECOR 1031");
    expect(parsed[0]!.crn).toBe("31467");
    expect(parsed[0]!.meetings).toHaveLength(2);
    expect(parsed[0]!.meetings.map((m) => m.day)).toEqual(["Tue", "Thu"]);
    expect(parsed[0]!.meetings[0]!.startTime).toBe("16:35");
    expect(parsed[0]!.meetings[0]!.endTime).toBe("17:55");
    expect(parsed[0]!.meetings[0]!.location).toBe("Southam Hall KM-TH");
    expect(parsed[0]!.meetings[0]!.startDate).toBe("2026-09-09");
  });

  it("parses Carleton exam schedule including building and seat rows", () => {
    const html = `
      <table>
        <tr>
          <th></th><th>Reg Term</th><th>CRN #</th><th>Course</th><th>Section</th><th>Title</th>
          <th>Exam Type</th><th>Exam Start Date</th><th>Exam Start Time</th><th>Exam End Date</th>
          <th>Exam End Time</th><th>Exam Duration (mins)</th><th>Exam Availability</th>
          <th>Bldg/Rm</th><th>Row(s)</th><th>Alternate Schedule/Type</th>
        </tr>
        <tr>
          <td>1</td><td>202630</td><td>31467</td><td>ECOR1031</td><td>A</td><td>Programming &amp; Data</td>
          <td>Final</td><td>DEC-12-2026</td><td>14:00</td><td>DEC-12-2026</td>
          <td>17:00</td><td>180</td><td>Fixed Duration</td><td>AH</td><td>7-29</td><td>No</td>
        </tr>
      </table>
    `;
    const exams = parseCarletonExamSchedule(html);
    expect(exams).toHaveLength(1);
    expect(exams[0]).toMatchObject({
      courseCode: "ECOR 1031",
      date: "2026-12-12",
      startTime: "14:00",
      endTime: "17:00",
      durationMinutes: 180,
      location: "AH",
      rows: "7-29",
      delivery: "in_person",
    });
  });

  it("parses Banner final grades and computes deterministic CGPA & projection", () => {
    const html = `
      <table class="datadisplaytable">
        <caption>Student Information</caption>
        <tr><th>Program:</th><td>Bachelor of Engineering</td></tr>
        <tr><th>Major:</th><td>Software Engineering</td></tr>
        <tr><th>Academic Standing:</th><td>Good Standing</td></tr>
      </table>
      <table class="datadisplaytable">
        <tr><th>CRN</th><th>Subject</th><th>Course</th><th>Section</th><th>Course Title</th><th>Campus</th><th>Final Grade</th><th>Attempted</th><th>Earned</th><th>GPA Hours</th><th>Quality Points</th></tr>
        <tr><td>11111</td><td>COMP</td><td>1405</td><td>A</td><td>Intro CS</td><td>Main</td><td>A</td><td>0.5</td><td>0.5</td><td>0.5</td><td>5.5</td></tr>
        <tr><td>22222</td><td>MATH</td><td>1004</td><td>B</td><td>Calculus I</td><td>Main</td><td>B+</td><td>0.5</td><td>0.5</td><td>0.5</td><td>4.5</td></tr>
      </table>
    `;
    const parsed = parseBannerFinalGrades(html, "202610", "Winter 2026");
    expect(parsed.profile.major).toBe("Software Engineering");
    expect(parsed.courses).toHaveLength(2);

    const cgpa = computeCgpaSummary(parsed.courses, "carleton");
    expect(cgpa.cumulativeGpa).toBe(10);
    expect(cgpa.totalEarnedCredits).toBe(1);

    const sim = simulateCgpa(parsed.courses, [{ credits: 0.5, expectedGrade: "A+" }], "carleton");
    expect(sim.projectedGpa).toBe(10.67);
    expect(sim.delta).toBe(0.67);
  });

  it("finds free study slots around real class meetings", () => {
    const html = `
      <table class="datadisplaytable">
        <tr><th class="ddtitle">Calculus - MATH 1005 - D</th></tr>
        <tr><th class="ddlabel">CRN:</th><td class="dddefault">33131</td></tr>
      </table>
      <table class="datadisplaytable">
        <caption>Scheduled Meeting Times</caption>
        <tr><th>Type</th><th>Time</th><th>Days</th><th>Where</th><th>Date Range</th><th>Schedule Type</th><th>Instructors</th></tr>
        <tr><td>Class</td><td>10:00 am - 11:30 am</td><td>M</td><td>AT 301</td><td>Sep 09, 2026 - Dec 11, 2026</td><td>Lecture</td><td>Prof</td></tr>
      </table>
    `;
    const meetings = parseBannerDetailSchedule(html)[0]!.meetings;
    const slots = findFreeStudySlots(meetings, {
      days: ["Mon"],
      dayStart: "08:30",
      dayEnd: "17:00",
    });
    expect(slots).toEqual([
      { day: "Mon", startTime: "08:30", endTime: "09:45", durationMinutes: 75 },
      { day: "Mon", startTime: "11:45", endTime: "17:00", durationMinutes: 315 },
    ]);
  });

  it("handles empty Banner holds and uAchieve audit requirements", () => {
    expect(parseBannerHolds("<p>No administrative holds exist on your record.</p>")).toEqual([]);
    const auditHtml = `
      <div class="auditProgramName">B.Eng. Software Engineering</div>
      <div>Overall CGPA: 10.45 Major CGPA: 10.80 12.0 credits earned 20.0 credits required</div>
      <div class="requirement statusOK"><div class="reqTitle">First Year Core</div></div>
      <div class="requirement statusNO"><div class="reqTitle">Complementary Studies</div><div>NEEDS: 1.0 credit (ECOR 3800)</div></div>
    `;
    const audit = parseUAchieveAuditHtml(auditHtml);
    expect(audit.overallGpa).toBe(10.45);
    expect(audit.requirements).toHaveLength(2);
    expect(audit.requirements[0]!.status).toBe("complete");
    expect(audit.requirements[1]!.remainingCourses).toContain("ECOR 3800");
    const incomplete = parseUAchieveAuditHtml(
      `<div class="requirement incomplete"><div class="reqTitle">Physics</div><div>NEEDS: 1.0 credit</div></div>`,
    );
    expect(incomplete.requirements[0]!.status).toBe("incomplete");
    expect(listUniversitySummaries().find((u) => u.id === "carleton")?.capabilities.singleSso).toBe(
      true,
    );
  });

  it("parses real Banner 8 captiontext detail schedules inside nested plaintable wrappers without duplicating rows", () => {
    const html = `
      <table class="plaintable" summary="Page layout">
        <tr><td>
          <table class="datadisplaytable" summary="This layout table is used to present the schedule course detail">
            <caption class="captiontext"><a href="/prod/bwskfshd.P_CrseSchdDetl">Intro to Digital Systems - SYSC 2310 - A</a></caption>
            <tr><th class="ddlabel">Associated Term:</th><td class="dddefault">Fall 2026</td></tr>
            <tr><th class="ddlabel">CRN:</th><td class="dddefault">34476</td></tr>
            <tr><th class="ddlabel">Status:</th><td class="dddefault">**Registered**</td></tr>
            <tr><th class="ddlabel">Assigned Instructor:</th><td class="dddefault">Dr. Ada Lovelace (<abbr title="Primary">P</abbr>)</td></tr>
            <tr><th class="ddlabel">Credits:</th><td class="dddefault">0.500</td></tr>
          </table>
          <table class="plaintable"><tr><td>spacer</td></tr></table>
          <table class="datadisplaytable" summary="Scheduled meeting times">
            <caption class="captiontext">Scheduled Meeting Times</caption>
            <tr>
              <th class="ddheader">Type</th><th class="ddheader">Time</th><th class="ddheader">Days</th>
              <th class="ddheader">Where</th><th class="ddheader">Date Range</th>
              <th class="ddheader">Schedule Type</th><th class="ddheader">Instructors</th>
            </tr>
            <tr>
              <td class="dddefault">Class</td>
              <td class="dddefault">2:35 pm – 3:55 pm</td>
              <td class="dddefault">TR</td>
              <td class="dddefault">Mackenzie Building 3275</td>
              <td class="dddefault">09-SEP-2026 – 08-DEC-2026</td>
              <td class="dddefault">Lecture</td>
              <td class="dddefault">Dr. Ada Lovelace (<abbr title="Primary">P</abbr>)</td>
            </tr>
          </table>
          <table class="datadisplaytable" summary="Lab course detail">
            <caption class="captiontext">Intro to Digital Systems - SYSC 2310 - L4E</caption>
            <tr><th class="ddlabel">Associated Term:</th><td class="dddefault">Fall 2026</td></tr>
            <tr><th class="ddlabel">CRN:</th><td class="dddefault">34477</td></tr>
            <tr><th class="ddlabel">Assigned Instructor:</th><td class="dddefault">TBA</td></tr>
          </table>
          <table class="datadisplaytable" summary="Lab meeting times">
            <caption class="captiontext">Scheduled Meeting Times</caption>
            <tr>
              <th>Type</th><th>Time</th><th>Days</th><th>Where</th><th>Date Range</th><th>Schedule Type</th><th>Instructors</th>
            </tr>
            <tr>
              <td>Class</td><td>11:35 am - 2:25 pm</td><td>W</td><td>ME 4390</td><td>Sep 09, 2026 - Dec 08, 2026</td><td>Laboratory</td><td>TBA</td>
            </tr>
          </table>
        </td></tr>
      </table>
    `;

    const parsed = parseBannerDetailSchedule(html);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.courseCode).toBe("SYSC 2310");
    expect(parsed[0]!.section).toBe("A");
    expect(parsed[0]!.instructor).toBe("Dr. Ada Lovelace");
    expect(parsed[0]!.meetings).toHaveLength(2);
    expect(parsed[0]!.meetings[0]).toMatchObject({
      day: "Tue",
      startTime: "14:35",
      endTime: "15:55",
      location: "Mackenzie Building 3275",
      instructor: "Dr. Ada Lovelace",
      startDate: "2026-09-09",
      endDate: "2026-12-08",
      kind: "Lecture",
    });

    expect(parsed[1]!.courseCode).toBe("SYSC 2310");
    expect(parsed[1]!.section).toBe("L4E");
    expect(parsed[1]!.instructor).toBeUndefined();
    expect(parsed[1]!.meetings).toHaveLength(1);
    expect(parsed[1]!.meetings[0]).toMatchObject({
      day: "Wed",
      startTime: "11:35",
      endTime: "14:25",
      location: "ME 4390",
      kind: "Lab",
    });
  });

  it("ranks the current Fall 2026 (View only) term ahead of Winter 2027 in December 2026 and parses Banner term forms", () => {
    const html = `
      <form action="/prod/bwcklibs.P_StoreTerm" method="post">
        <input type="hidden" name="name_var_name" value="term_in" />
        <input type="hidden" name="calling_proc_name" value="bwskfshd.P_CrseSchdDetl" />
        <select name="term_in">
          <option value="202710">Winter 2027</option>
          <option value="202630">Fall 2026 (View only)</option>
          <option value="202620">Summer 2026 (View only)</option>
          <option value="202610">Winter 2026 (View only)</option>
        </select>
      </form>
    `;
    const options = parseBannerTermOptions(html);
    const ranked = rankBannerTermOptions(options, new Date("2026-12-05T15:00:00Z"));
    expect(ranked[0]?.code).toBe("202630");
    expect(ranked[0]?.label).toContain("Fall 2026");

    const form = parseBannerTermForm(html);
    expect(form).toEqual({
      action: "/prod/bwcklibs.P_StoreTerm",
      hiddenFields: {
        name_var_name: "term_in",
        calling_proc_name: "bwskfshd.P_CrseSchdDetl",
      },
    });

    expect(
      parseBannerMetaRefresh(
        '<meta http-equiv="refresh" content="0;url=/prod/bwskfshd.P_CrseSchdDetl">',
      ),
    ).toBe("/prod/bwskfshd.P_CrseSchdDetl");
    expect(
      parseBannerMetaRefresh(
        '<meta http-equiv="refresh" content="0;url=/prod/twbkwbis.p_idm_logout">',
      ),
    ).toBeNull();
  });

  it("ignores class names mentioned in style blocks and finds later logout redirects", () => {
    const auditHtml = `
      <html><head><style>.auditProgramName{color:red}.reqTitle{font-weight:bold}</style></head><body>
        <div class="auditProgramName">B.Eng. Software Engineering</div>
        <div class="requirement statusOK"><div class="reqTitle">First Year Core</div></div>
        <div class="requirement statusNO"><div class="reqTitle">Complementary Studies</div></div>
      </body></html>
    `;
    const parsed = parseUAchieveAuditHtml(auditHtml);
    expect(parsed.program).toBe("B.Eng. Software Engineering");
    expect(parsed.requirements.map((r) => r.title)).toEqual([
      "First Year Core",
      "Complementary Studies",
    ]);

    expect(
      isBannerSessionExpired(
        `<script>location.href = "/home";</script><script>location.replace('/prod/twbkwbis.p_idm_logout');</script>`,
      ),
    ).toBe(true);
  });

  it("distinguishes Banner logout meta-refresh bounces from ordinary navbar Exit links", () => {
    const authedWithExitLink = `
      <html><head><title>Student Detail Schedule</title></head><body>
        <a href="/prod/twbkwbis.p_idm_logout">EXIT</a>
        <table class=datadisplaytable>
          <caption class="captiontext">Intro to Digital Systems - SYSC 2310 - A</caption>
          <tr><th>CRN:</th><td>34476</td></tr>
        </table>
      </body></html>
    `;
    expect(isBannerSessionExpired(authedWithExitLink)).toBe(false);
    expect(
      isBannerSessionExpired(
        '<meta http-equiv="refresh" content="0;url=/prod/twbkwbis.p_idm_logout">',
      ),
    ).toBe(true);
    expect(isBannerSessionExpired("<title>User Login</title>")).toBe(true);
  });

  it("classifies uAchieve requirements regardless of class order and drops out-of-range GPAs", () => {
    const auditHtml = `
      <html><body>
        <div class="auditProgramName">  B.C.S. Honours Computer Science  </div>
        <p>Overall CGPA: 84.50</p>
        <p>Major CGPA: 10.85</p>
        <div class="statusOK requirement">
          <div class="reqTitle">Core CS Courses</div>
          <p>COMP 1405 COMP 1406</p>
        </div>
        <div class="statusIP requirement">
          <div class="reqTitle">Upper-Year Electives</div>
          <p>NEEDS: 1.5 credits</p>
        </div>
        <div class="requirement statusNO">
          <div class="reqTitle">Breadth Requirement</div>
          <p>NEEDS: 0.5 credits</p>
        </div>
      </body></html>
    `;
    const parsed = parseUAchieveAuditHtml(auditHtml);
    expect(parsed.overallGpa).toBeUndefined();
    expect(parsed.majorGpa).toBe(10.85);
    expect(parsed.requirements).toHaveLength(3);
    expect(parsed.requirements[0]).toMatchObject({
      title: "Core CS Courses",
      status: "complete",
      remainingCourses: [],
    });
    expect(parsed.requirements[1]).toMatchObject({
      title: "Upper-Year Electives",
      status: "in_progress",
    });
    expect(parsed.requirements[2]).toMatchObject({
      title: "Breadth Requirement",
      status: "incomplete",
    });
  });

  it("rejects prototype-key grade names in CGPA simulation and handles midnight-crossing meetings & duplicate days in study slots", () => {
    const sim = simulateCgpa([], [{ credits: 0.5, expectedGrade: "toString" }], "carleton");
    expect(sim.projectedGpa).toBeNull();
    expect(sim.unmappedGrades).toEqual(["toString"]);

    const summary = computeCgpaSummary(
      [
        {
          termCode: "202630",
          termLabel: "Fall 2026",
          courseCode: "COMP 1001",
          title: "Intro",
          finalGrade: "constructor",
          attemptedCredits: 0.5,
          earnedCredits: 0,
          gpaHours: 0,
          qualityPoints: 0,
        },
      ],
      "carleton",
    );
    expect(summary.cumulativeGpa).toBeNull();

    const lateMeeting = {
      id: "m_late" as never,
      courseId: "c1" as never,
      kind: "Lab" as const,
      day: "Mon" as const,
      startTime: "19:30",
      endTime: "00:30",
    };
    const slots = findFreeStudySlots([lateMeeting], {
      days: ["Mon", "Mon"],
      dayStart: "18:00",
      dayEnd: "21:00",
      minDurationMinutes: 60,
      bufferMinutes: 15,
    });
    // 18:00-19:15 (75m) is free; 19:15-21:00 is blocked by the midnight-crossing lab, and Mon is not duplicated.
    expect(slots).toEqual([
      { day: "Mon", startTime: "18:00", endTime: "19:15", durationMinutes: 75 },
    ]);
  });

  it("parses Banner 8 detail schedules whose ddtitle <th> has no <tr> wrapper and whose CRN uses <ACRONYM>", () => {
    const html = `
      <table CLASS="datadisplaytable" SUMMARY="This layout table is used to present the schedule course detail">
      <th colspan="3" CLASS="ddtitle" scope="colgroup"><a href="https://lms.example.edu/">Synthetic Systems - SYNT 1010 - A</a></th>
      <tr>
      <th colspan="2" CLASS="ddlabel" scope="row">Associated Term:</th>
      <td CLASS="dddefault">Fall 2026 (September-December)</td>
      </tr>
      <tr>
      <th colspan="2" CLASS="ddlabel" scope="row"><ACRONYM title = "Course Reference Number">CRN</ACRONYM>:</th>
      <td CLASS="dddefault">90101</td>
      </tr>
      <tr>
      <th colspan="2" CLASS="ddlabel" scope="row">Assigned Instructor:</th>
      <TD CLASS="dddefault">Dr. Example Prof</TD>
      </tr>
      <tr>
      <th colspan="2" CLASS="ddlabel" scope="row">Credits:</th>
      <td CLASS="dddefault">    0.500</td>
      </tr>
      </table>
      <table CLASS="datadisplaytable" SUMMARY="This table lists the scheduled meeting times and assigned instructors for this class.."><caption class="captiontext">Scheduled Meeting Times</caption>
      <tr>
      <th CLASS="ddheader" scope="col">Type</th>
      <th CLASS="ddheader" scope="col">Time</th>
      <th CLASS="ddheader" scope="col">Days</th>
      <th CLASS="ddheader" scope="col">Where</th>
      <th CLASS="ddheader" scope="col">Date Range</th>
      <th CLASS="ddheader" scope="col">Schedule Type</th>
      <th CLASS="ddheader" scope="col">Instructors</th>
      </tr>
      <tr>
      <td CLASS="dddefault">Class</td>
      <td CLASS="dddefault">4:35 pm - 5:55 pm</td>
      <td CLASS="dddefault">TR</td>
      <td CLASS="dddefault">Example Hall 101</td>
      <td CLASS="dddefault">Sep 09, 2026 - Dec 11, 2026</td>
      <td CLASS="dddefault">Lecture</td>
      <td CLASS="dddefault">Dr. Example   Prof (<ABBR title= "Primary">P</ABBR>)</td>
      </tr>
      </table>
    `;
    const parsed = parseBannerDetailSchedule(html);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      courseCode: "SYNT 1010",
      section: "A",
      crn: "90101",
      termLabel: "Fall 2026 (September-December)",
      instructor: "Dr. Example Prof",
      credits: 0.5,
    });
    expect(parsed[0]!.meetings).toHaveLength(2);
    expect(parsed[0]!.meetings[0]).toMatchObject({
      crn: "90101",
      day: "Tue",
      startTime: "16:35",
      endTime: "17:55",
      location: "Example Hall 101",
      instructor: "Dr. Example Prof",
      kind: "Lecture",
      startDate: "2026-09-09",
      endDate: "2026-12-11",
    });
  });

  it("parses Carleton exam schedule rows whose <td> cells close with mismatched </th> tags inside an unclosed outer layout table", () => {
    const html = `
      <table border="0" cellspacing="7" cellpadding="0" summary="Table for layout purposes">
      <tr>
      <td align="right"><a href="https://portal.example.edu/print">Printer Friendly Version<td>
      </tr>
      <table border="0" cellspacing="7" cellpadding="" summary="Table for layout purposes">
      <tr>
      <font face="ms sans serif" size="1"><b>
      <th align="left">&nbsp;</th>
      <th align="left">Reg Term</th>
      <th align="left">CRN #</th>
      <th align="left">Course</th>
      <th align="left">Section</th>
      <th align="left">Title</th>
      <th align="left">Exam Type</th>
      <th align="left">Exam Start Date  </th>
      <th align="left">Exam Start Time  </th>
      <th align="left">Exam End Date  </th>
      <th align="left">Exam End Time  </th>
      <th align="left">Exam Duration (mins)</th>
      <th align="left">Exam Availability</th>
      <th align="left">Bldg/Rm</th>
      <th align="left">Row(s)</th>
      <th align="left">Alternate Schedule/Type</th>
      </tr>
      <tr>
      <font face="ms sans serif" size="1">
      <td align="left">1</th>
      <td align="left">202630</th>
      <td align="left">90101</th>
      <td align="left">SYNT1010</th>
      <td align="left">A</th>
      <td align="left">Synthetic Systems</th>
      <td align="left">Final</th>
      <td align="left">DEC-12-2026</td>
      <td align="left">14:00</td>
      <td align="left">DEC-12-2026</td>
      <td align="left">17:00</td>
      <td align="left">180</th>
      <td align="left">Fixed Duration</th>
      <td align="left">EX</th>
      <td align="left">1-12</th>
      <td align="left">No</th>
      </tr>
      </table>
    `;
    const exams = parseCarletonExamSchedule(html);
    expect(exams).toHaveLength(1);
    expect(exams[0]).toMatchObject({
      courseCode: "SYNT 1010",
      crn: "90101",
      termCode: "202630",
      section: "A",
      title: "Synthetic Systems",
      examType: "Final",
      date: "2026-12-12",
      startTime: "14:00",
      endTime: "17:00",
      durationMinutes: 180,
      availability: "Fixed Duration",
      location: "EX",
      rows: "1-12",
      delivery: "in_person",
      alternate: false,
    });
  });
});

describe("hostile portal HTML", () => {
  it("strips unclosed style tags and term options in linear time", async () => {
    const { stripHtml } = await import("./html-text.js");
    const started = performance.now();
    stripHtml("<style>".repeat(40_000) + "<p>Fall</p>");
    parseBannerTermOptions("<select name=term_in>" + "<option value=202630>Fall".repeat(40_000));
    expect(performance.now() - started).toBeLessThan(500);
    expect(stripHtml("<p>a</p><style>.x{}</style><script>bad()</script>b")).toBe("a b");
    expect(
      parseBannerTermOptions(
        '<select name="term_in"><option value="202630">Fall 2026</option><option value="202710">Winter 2027</option></select>',
      ),
    ).toEqual([
      { code: "202630", label: "Fall 2026" },
      { code: "202710", label: "Winter 2027" },
    ]);
  });
});
