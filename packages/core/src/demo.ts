import type {
  Announcement,
  AnnouncementId,
  Assessment,
  AssessmentId,
  CategoryId,
  Change,
  ChangeId,
  ClassMeeting,
  Course,
  CourseId,
  DegreeAuditSummary,
  ExamEvent,
  ExamId,
  MeetingId,
  SemesterView,
  Source,
  SourceId,
  StudentProfile,
  Task,
  TaskId,
  TranscriptCourse,
  Weekday,
} from "@hayzen/contracts";
import { createQuoteAnchor } from "./citations.js";
import { addCalendarDays, DEFAULT_TIMEZONE, getLocalParts, localDateTimeToUtcMs } from "./time.js";

/**
 * Generates a realistic Carleton University demo semester relative to `now` so first-run onboarding
 * opens directly onto an immediately understandable Today, Courses, Grades, Calendar, and Inbox view.
 */
const WEEKDAY_NAMES: Readonly<Record<Weekday, string>> = {
  Mon: "Monday",
  Tue: "Tuesday",
  Wed: "Wednesday",
  Thu: "Thursday",
  Fri: "Friday",
  Sat: "Saturday",
  Sun: "Sunday",
};

export function createDemoSemester(now: Date = new Date()): SemesterView {
  const local = getLocalParts(now, DEFAULT_TIMEZONE);
  const today = local.date;
  const isoNow = now.toISOString();

  const dueAt = (offsetDays: number, hour = 23, minute = 59) => {
    const date = addCalendarDays(today, offsetDays);
    const instant = new Date(
      localDateTimeToUtcMs(date, hour, minute, 0, DEFAULT_TIMEZONE),
    ).toISOString();
    return { instant, date, tz: DEFAULT_TIMEZONE, dateOnly: false as const };
  };

  const weekdayName = (offsetDays: number) =>
    WEEKDAY_NAMES[getLocalParts(new Date(dueAt(offsetDays).instant), DEFAULT_TIMEZONE).weekday];
  const a3NewDueDay = weekdayName(4);

  const cComp = "course_demo_comp3005" as CourseId;
  const cSysc = "course_demo_sysc2310" as CourseId;
  const cStat = "course_demo_stat2507" as CourseId;
  const cPhil = "course_demo_phil2001" as CourseId;

  const catAssign = "cat_demo_comp_assign" as CategoryId;
  const catMid = "cat_demo_comp_mid" as CategoryId;
  const catProj = "cat_demo_comp_proj" as CategoryId;
  const catFinal = "cat_demo_comp_final" as CategoryId;

  const courses: Course[] = [
    {
      id: cComp,
      code: "COMP 3005",
      name: "Database Management Systems",
      color: "denim",
      term: "Fall 2026",
      universityId: "carleton",
      instructor: "Prof. Elena Vance",
      email: "elena.vance@carleton.ca",
      lmsUpdates: { unreadFeedback: 1, unreadDiscussions: 3, observedAt: isoNow },
      grading: {
        categories: [
          { id: catAssign, name: "Assignments", weight: 30, dropLowest: 1, itemWeighting: "equal" },
          { id: catMid, name: "Midterm", weight: 20, dropLowest: 0, itemWeighting: "equal" },
          { id: catProj, name: "Final Project", weight: 20, dropLowest: 0, itemWeighting: "equal" },
          { id: catFinal, name: "Final Exam", weight: 30, dropLowest: 0, itemWeighting: "equal" },
        ],
        minimumExam: {
          assessmentId: "asmt_demo_comp_final" as AssessmentId,
          score: 50,
        },
      },
    },
    {
      id: cSysc,
      code: "SYSC 2310",
      name: "Introduction to Digital Systems",
      color: "moss",
      term: "Fall 2026",
      universityId: "carleton",
      instructor: "Prof. Marcus Reid",
      email: "marcus.reid@carleton.ca",
    },
    {
      id: cStat,
      code: "STAT 2507",
      name: "Introduction to Statistical Modeling I",
      color: "ochre",
      term: "Fall 2026",
      universityId: "carleton",
      instructor: "Prof. Priya Nair",
      email: "priya.nair@carleton.ca",
      lmsUpdates: {
        unreadFeedback: 0,
        unreadDiscussions: 1,
        unattemptedQuizzes: 1,
        observedAt: isoNow,
      },
    },
    {
      id: cPhil,
      code: "PHIL 2001",
      name: "Symbolic Logic",
      color: "plum",
      term: "Fall 2026",
      universityId: "carleton",
      instructor: "Prof. Daniel Cho",
      email: "daniel.cho@carleton.ca",
    },
  ];

  const srcCompOutlineText =
    "COMP 3005 Course Outline (Fall 2026)\n\nEvaluation Scheme:\n- 4 Assignments (30% total, lowest assignment dropped)\n- Midterm Exam (20%)\n- Final Project (20%)\n- Final Exam (30% — students must earn at least 50% on the final exam to pass the course).\n\nLate policy: 10% per day up to 48 hours.";
  const srcCompAnnText = `Hi everyone,\n\nBecause the PostgreSQL lab cluster had maintenance yesterday, I am moving Assignment 3: Query Optimization & Indexing from tomorrow night to ${a3NewDueDay} at 11:59 PM. No late penalty will apply before ${a3NewDueDay} 11:59 PM.\n\nBest,\nProf. Vance`;
  const srcSyscAnnText =
    "Reminder for SYSC 2310 sections A & B:\n\nLab 4: Finite State Machines pre-lab checklist must be uploaded before your scheduled lab slot. Also, Midterm 1 weight has been adjusted from 15% to 20% and the Final Exam from 65% to 60%, as voted in lecture.";
  const srcStatSyllabusText =
    "STAT 2507 Course Outline\nWeekly online quizzes (20% total), Assignment 1 (15%), Assignment 2 (15%), Midterm (20%), Final Exam (30%). Calculator permitted: non-programmable only.";
  const srcStatAnnText =
    "Quiz 5 (Normal Approximation) opens tomorrow at 8:00 AM and closes the following evening at 11:59 PM. You have 45 minutes once started; bring your z-table formula sheet.";

  const sCompOutline = "src_demo_comp_outline" as SourceId;
  const sCompAnn = "src_demo_comp_ann_a3" as SourceId;
  const sSyscAnn = "src_demo_sysc_ann_m1" as SourceId;
  const sStatOutline = "src_demo_stat_outline" as SourceId;
  const sStatAnn = "src_demo_stat_ann_q5" as SourceId;

  const sources: Source[] = [
    {
      id: sCompOutline,
      courseId: cComp,
      kind: "syllabus",
      title: "COMP 3005 Course Outline — Fall 2026",
      quote: "students must earn at least 50% on the final exam to pass the course",
      fullText: srcCompOutlineText,
      anchor: createQuoteAnchor(
        srcCompOutlineText,
        "students must earn at least 50% on the final exam to pass the course",
      ),
      location: "Brightspace · Course Information · Outline PDF",
      url: "https://brightspace.carleton.ca/d2l/home",
      observedAt: isoNow,
      authority: "official",
    },
    {
      id: sCompAnn,
      courseId: cComp,
      kind: "brightspace_announcement",
      title: `Assignment 3 deadline extended to ${a3NewDueDay}`,
      quote: `I am moving Assignment 3: Query Optimization & Indexing from tomorrow night to ${a3NewDueDay} at 11:59 PM.`,
      fullText: srcCompAnnText,
      anchor: createQuoteAnchor(
        srcCompAnnText,
        `I am moving Assignment 3: Query Optimization & Indexing from tomorrow night to ${a3NewDueDay} at 11:59 PM.`,
      ),
      location: "Brightspace · COMP 3005 · Announcements",
      url: "https://brightspace.carleton.ca/d2l/home",
      observedAt: isoNow,
      authority: "official",
    },
    {
      id: sSyscAnn,
      courseId: cSysc,
      kind: "brightspace_announcement",
      title: "Lab 4 pre-lab & Midterm 1 weight update",
      quote:
        "Midterm 1 weight has been adjusted from 15% to 20% and the Final Exam from 65% to 60%, as voted in lecture.",
      fullText: srcSyscAnnText,
      anchor: createQuoteAnchor(
        srcSyscAnnText,
        "Midterm 1 weight has been adjusted from 15% to 20% and the Final Exam from 65% to 60%, as voted in lecture.",
      ),
      location: "Brightspace · SYSC 2310 · Announcements",
      url: "https://brightspace.carleton.ca/d2l/home",
      observedAt: isoNow,
      authority: "official",
    },
    {
      id: sStatOutline,
      courseId: cStat,
      kind: "syllabus",
      title: "STAT 2507 Course Outline",
      quote:
        "Weekly online quizzes (20% total), Assignment 1 (15%), Assignment 2 (15%), Midterm (20%), Final Exam (30%).",
      fullText: srcStatSyllabusText,
      anchor: createQuoteAnchor(
        srcStatSyllabusText,
        "Weekly online quizzes (20% total), Assignment 1 (15%), Assignment 2 (15%), Midterm (20%), Final Exam (30%).",
      ),
      location: "Brightspace · STAT 2507 · Syllabus",
      url: "https://brightspace.carleton.ca/d2l/home",
      observedAt: isoNow,
      authority: "official",
    },
    {
      id: sStatAnn,
      courseId: cStat,
      kind: "brightspace_announcement",
      title: "Quiz 5 availability window & formula sheet",
      quote: srcStatAnnText,
      fullText: srcStatAnnText,
      anchor: createQuoteAnchor(srcStatAnnText, srcStatAnnText),
      location: "Brightspace · STAT 2507 · Announcements",
      url: "https://lms.example.edu/d2l/lms/news/main.d2l?ou=demo_stat2507",
      observedAt: isoNow,
      authority: "official",
    },
  ];

  const announcements: Announcement[] = [
    {
      id: "ann_demo_comp_a3" as AnnouncementId,
      courseId: cComp,
      title: `Assignment 3 deadline extended to ${a3NewDueDay}`,
      body: srcCompAnnText,
      postedAt: new Date(now.getTime() - 5 * 3_600_000).toISOString(),
      externalId: "demo_comp3005:news:101",
      url: "https://lms.example.edu/d2l/lms/news/main.d2l?ou=demo_comp3005",
      sourceId: sCompAnn,
    },
    {
      id: "ann_demo_stat_q5" as AnnouncementId,
      courseId: cStat,
      title: "Quiz 5 availability window & formula sheet",
      body: srcStatAnnText,
      postedAt: new Date(now.getTime() - 28 * 3_600_000).toISOString(),
      externalId: "demo_stat2507:news:201",
      url: "https://lms.example.edu/d2l/lms/news/main.d2l?ou=demo_stat2507",
      sourceId: sStatAnn,
    },
    {
      id: "ann_demo_sysc_m1" as AnnouncementId,
      courseId: cSysc,
      title: "Lab 4 pre-lab & Midterm 1 weight update",
      body: srcSyscAnnText,
      postedAt: new Date(now.getTime() - 3 * 86_400_000).toISOString(),
      externalId: "demo_sysc2310:news:301",
      url: "https://lms.example.edu/d2l/lms/news/main.d2l?ou=demo_sysc2310",
      sourceId: sSyscAnn,
    },
  ];

  const aCompA3 = "asmt_demo_comp_a3" as AssessmentId;
  const aSyscM1 = "asmt_demo_sysc_m1" as AssessmentId;
  const aSyscFinal = "asmt_demo_sysc_final" as AssessmentId;

  const assessments: Assessment[] = [
    // COMP 3005 (category mode + drop lowest + 50% min final)
    {
      id: "asmt_demo_comp_a1" as AssessmentId,
      courseId: cComp,
      title: "Assignment 1: Relational Algebra",
      kind: "Assignment",
      due: dueAt(-21),
      weight: 10,
      categoryId: catAssign,
      score: 92,
      displayedGrade: "92%",
      state: "graded",
      sourceIds: [sCompOutline],
    },
    {
      id: "asmt_demo_comp_a2" as AssessmentId,
      courseId: cComp,
      title: "Assignment 2: SQL Normalization",
      kind: "Assignment",
      due: dueAt(-10),
      weight: 10,
      categoryId: catAssign,
      score: 74,
      displayedGrade: "74%",
      feedback:
        "Good decomposition to 3NF. You lost marks for the missing BCNF justification in Q4.",
      submissionTracked: true,
      submittedAt: new Date(now.getTime() - 11 * 86_400_000).toISOString(),
      state: "graded",
      sourceIds: [sCompOutline],
    },
    {
      id: aCompA3,
      courseId: cComp,
      title: "Assignment 3: Query Optimization & Indexing",
      kind: "Assignment",
      due: dueAt(1),
      closesAt: dueAt(6),
      submittable: true,
      weight: 10,
      categoryId: catAssign,
      score: null,
      state: "upcoming",
      sourceIds: [sCompOutline, sCompAnn],
    },
    {
      id: "asmt_demo_comp_a4" as AssessmentId,
      courseId: cComp,
      title: "Assignment 4: Transactions & Locking",
      kind: "Assignment",
      due: dueAt(14),
      weight: 10,
      categoryId: catAssign,
      score: null,
      submissionTracked: true,
      submittedAt: new Date(now.getTime() - 86_400_000).toISOString(),
      url: "https://brightspace.carleton.ca/d2l/home",
      state: "submitted",
      sourceIds: [sCompOutline],
    },
    {
      id: "asmt_demo_comp_mid" as AssessmentId,
      courseId: cComp,
      title: "Midterm Exam",
      kind: "Exam",
      due: dueAt(-5, 14, 30),
      weight: 20,
      categoryId: catMid,
      score: 84,
      displayedGrade: "84%",
      state: "graded",
      sourceIds: [sCompOutline],
    },
    {
      id: "asmt_demo_comp_proj" as AssessmentId,
      courseId: cComp,
      title: "Final Project: Schema & Query Engine",
      kind: "Project",
      due: dueAt(24),
      weight: 20,
      categoryId: catProj,
      score: null,
      state: "upcoming",
      sourceIds: [sCompOutline],
    },
    {
      id: "asmt_demo_comp_final" as AssessmentId,
      courseId: cComp,
      title: "Final Exam",
      kind: "Exam",
      due: dueAt(35, 9, 0),
      weight: 30,
      categoryId: catFinal,
      score: null,
      state: "upcoming",
      sourceIds: [sCompOutline],
    },

    // SYSC 2310 (flat weighted)
    {
      id: "asmt_demo_sysc_lab3" as AssessmentId,
      courseId: cSysc,
      title: "Lab 3: Combinational Decoders",
      kind: "Lab",
      due: dueAt(-7, 17, 0),
      weight: 10,
      score: 95,
      displayedGrade: "19 / 20",
      submissionTracked: true,
      // Handed in 40 minutes after the 17:00 deadline, so the demo shows a late hand-in.
      submittedAt: dueAt(-7, 17, 40).instant,
      state: "graded",
      sourceIds: [],
    },
    {
      id: "asmt_demo_sysc_lab4" as AssessmentId,
      courseId: cSysc,
      title: "Lab 4: Finite State Machines",
      kind: "Lab",
      due: dueAt(0, 17, 30),
      weight: 10,
      score: null,
      submissionTracked: true,
      url: "https://brightspace.carleton.ca/d2l/home",
      state: "upcoming",
      sourceIds: [sSyscAnn],
    },
    {
      id: aSyscM1,
      courseId: cSysc,
      title: "Midterm 1",
      kind: "Exam",
      due: dueAt(5, 11, 30),
      weight: 15,
      score: null,
      state: "upcoming",
      sourceIds: [sSyscAnn],
    },
    {
      id: aSyscFinal,
      courseId: cSysc,
      title: "Final Exam",
      kind: "Exam",
      due: dueAt(38, 14, 0),
      weight: 65,
      score: null,
      state: "upcoming",
      sourceIds: [],
    },

    // STAT 2507
    {
      id: "asmt_demo_stat_a1" as AssessmentId,
      courseId: cStat,
      title: "Assignment 1: Probability & Distributions",
      kind: "Assignment",
      due: dueAt(-12),
      weight: 15,
      score: 88,
      displayedGrade: "88%",
      state: "graded",
      sourceIds: [sStatOutline],
    },
    {
      id: "asmt_demo_stat_q5" as AssessmentId,
      courseId: cStat,
      title: "Quiz 5: Normal Approximation",
      kind: "Quiz",
      availableFrom: dueAt(1, 8, 0),
      due: dueAt(2, 23, 59),
      closesAt: dueAt(2, 23, 59),
      submittable: true,
      weight: 20,
      score: null,
      state: "upcoming",
      sourceIds: [sStatOutline],
    },
    {
      id: "asmt_demo_stat_mid" as AssessmentId,
      courseId: cStat,
      title: "Midterm Exam",
      kind: "Exam",
      due: dueAt(8, 18, 0),
      weight: 20,
      score: null,
      state: "upcoming",
      sourceIds: [sStatOutline],
    },
    {
      id: "asmt_demo_stat_a2" as AssessmentId,
      courseId: cStat,
      title: "Assignment 2: Hypothesis Testing",
      kind: "Assignment",
      due: dueAt(19),
      weight: 15,
      score: null,
      state: "upcoming",
      sourceIds: [sStatOutline],
    },
    {
      id: "asmt_demo_stat_final" as AssessmentId,
      courseId: cStat,
      title: "Final Exam",
      kind: "Exam",
      due: dueAt(36, 9, 0),
      weight: 30,
      score: null,
      state: "upcoming",
      sourceIds: [sStatOutline],
    },

    // PHIL 2001
    {
      id: "asmt_demo_phil_pset2" as AssessmentId,
      courseId: cPhil,
      title: "Problem Set 2: Natural Deduction",
      kind: "Assignment",
      due: dueAt(3, 17, 0),
      weight: 25,
      score: null,
      state: "upcoming",
      sourceIds: [],
    },
    {
      id: "asmt_demo_phil_mid" as AssessmentId,
      courseId: cPhil,
      title: "In-Class Test",
      kind: "Exam",
      due: dueAt(-3, 13, 0),
      weight: 35,
      score: 91,
      displayedGrade: "91%",
      state: "graded",
      sourceIds: [],
    },
    {
      id: "asmt_demo_phil_final" as AssessmentId,
      courseId: cPhil,
      title: "Final Exam",
      kind: "Exam",
      due: dueAt(40, 14, 0),
      weight: 40,
      score: null,
      state: "upcoming",
      sourceIds: [],
    },
  ];

  const meetings: ClassMeeting[] = [
    {
      id: "mtg_1" as MeetingId,
      courseId: cComp,
      kind: "Lecture",
      day: "Mon",
      startTime: "10:05",
      endTime: "11:25",
      location: "Southam Hall 306",
    },
    {
      id: "mtg_2" as MeetingId,
      courseId: cComp,
      kind: "Lecture",
      day: "Wed",
      startTime: "10:05",
      endTime: "11:25",
      location: "Southam Hall 306",
    },
    {
      id: "mtg_3" as MeetingId,
      courseId: cSysc,
      kind: "Lecture",
      day: "Tue",
      startTime: "11:35",
      endTime: "12:55",
      location: "Mackenzie 3275",
    },
    {
      id: "mtg_4" as MeetingId,
      courseId: cSysc,
      kind: "Lecture",
      day: "Thu",
      startTime: "11:35",
      endTime: "12:55",
      location: "Mackenzie 3275",
    },
    {
      id: "mtg_5" as MeetingId,
      courseId: cSysc,
      kind: "Lab",
      day: "Fri",
      startTime: "14:35",
      endTime: "17:25",
      location: "Mackenzie 4377",
    },
    {
      id: "mtg_6" as MeetingId,
      courseId: cStat,
      kind: "Lecture",
      day: "Mon",
      startTime: "13:05",
      endTime: "14:25",
      location: "Tory 360",
    },
    {
      id: "mtg_7" as MeetingId,
      courseId: cStat,
      kind: "Lecture",
      day: "Wed",
      startTime: "13:05",
      endTime: "14:25",
      location: "Tory 360",
    },
    {
      id: "mtg_8" as MeetingId,
      courseId: cStat,
      kind: "Tutorial",
      day: "Fri",
      startTime: "10:35",
      endTime: "11:25",
      location: "Herzberg 4351",
    },
    {
      id: "mtg_9" as MeetingId,
      courseId: cPhil,
      kind: "Lecture",
      day: "Tue",
      startTime: "14:35",
      endTime: "15:55",
      location: "Paterson Hall 303",
    },
    {
      id: "mtg_10" as MeetingId,
      courseId: cPhil,
      kind: "Lecture",
      day: "Thu",
      startTime: "14:35",
      endTime: "15:55",
      location: "Paterson Hall 303",
    },
  ];

  const tasks: Task[] = [
    {
      id: "task_demo_1" as TaskId,
      title: "Finish pre-lab truth table for SYSC 2310 Lab 4",
      courseId: cSysc,
      assessmentId: "asmt_demo_sysc_lab4" as AssessmentId,
      due: dueAt(0, 16, 0),
      done: false,
      createdAt: isoNow,
    },
    {
      id: "task_demo_2" as TaskId,
      title: "Run EXPLAIN ANALYZE screenshots for COMP 3005 Assignment 3",
      courseId: cComp,
      assessmentId: aCompA3,
      due: dueAt(2, 18, 0),
      done: false,
      createdAt: isoNow,
    },
    {
      id: "task_demo_3" as TaskId,
      title: "Review z-table formula sheet before STAT 2507 Quiz 5",
      courseId: cStat,
      assessmentId: "asmt_demo_stat_q5" as AssessmentId,
      due: dueAt(2, 20, 0),
      done: false,
      createdAt: isoNow,
    },
  ];

  const newA3Due = dueAt(4);
  const changes: Change[] = [
    {
      id: "chg_demo_comp_a3_due" as ChangeId,
      courseId: cComp,
      entityType: "assessment",
      entityId: aCompA3,
      entityTitle: "Assignment 3: Query Optimization & Indexing",
      field: "due",
      oldValue: dueAt(1),
      newValue: newA3Due,
      oldDisplay: `${addCalendarDays(today, 1)} · 11:59 PM`,
      newDisplay: `${newA3Due.date} · 11:59 PM`,
      reason:
        "Prof. Vance extended the deadline in a Brightspace announcement due to PostgreSQL lab cluster maintenance.",
      proposedBy: "brightspace_sync",
      sourceIds: [sCompAnn],
      status: "pending",
      createdAt: isoNow,
    },
    {
      id: "chg_demo_sysc_m1_weight" as ChangeId,
      courseId: cSysc,
      entityType: "assessment",
      entityId: aSyscM1,
      entityTitle: "Midterm 1",
      field: "weight",
      oldValue: 15,
      newValue: 20,
      oldDisplay: "15%",
      newDisplay: "20%",
      reason:
        "SYSC 2310 announcement adjusted Midterm 1 from 15% to 20% and the Final Exam from 65% to 60%.",
      proposedBy: "brightspace_sync",
      sourceIds: [sSyscAnn],
      status: "pending",
      createdAt: isoNow,
    },
    {
      id: "chg_demo_sysc_final_weight" as ChangeId,
      courseId: cSysc,
      entityType: "assessment",
      entityId: aSyscFinal,
      entityTitle: "Final Exam",
      field: "weight",
      oldValue: 65,
      newValue: 60,
      oldDisplay: "65%",
      newDisplay: "60%",
      reason:
        "SYSC 2310 announcement adjusted Midterm 1 from 15% to 20% and the Final Exam from 65% to 60%.",
      proposedBy: "brightspace_sync",
      sourceIds: [sSyscAnn],
      status: "pending",
      createdAt: isoNow,
    },
  ];

  const exams: ExamEvent[] = [
    {
      id: "exam_demo_comp3005" as ExamId,
      courseId: cComp,
      courseCode: "COMP 3005",
      section: "A",
      title: "Database Management Systems",
      crn: "31204",
      termCode: "202630",
      examType: "Final",
      date: addCalendarDays(today, 11),
      startTime: "14:00",
      endTime: "17:00",
      durationMinutes: 180,
      availability: "Fixed Duration",
      location: "Fieldhouse (FH)",
      rows: "12-24",
      delivery: "in_person",
      alternate: false,
      sourceIds: [sCompOutline],
    },
    {
      id: "exam_demo_sysc2310" as ExamId,
      courseId: cSysc,
      courseCode: "SYSC 2310",
      section: "B",
      title: "Introduction to Digital Systems",
      crn: "34470",
      termCode: "202630",
      examType: "Final",
      date: addCalendarDays(today, 14),
      startTime: "09:00",
      endTime: "11:30",
      durationMinutes: 150,
      availability: "Fixed Duration",
      location: "Alumni Hall (AH)",
      rows: "7-18",
      delivery: "in_person",
      alternate: false,
      sourceIds: [],
    },
    {
      id: "exam_demo_stat2507" as ExamId,
      courseId: cStat,
      courseCode: "STAT 2507",
      section: "C",
      title: "Introduction to Statistical Modeling I",
      crn: "32819",
      termCode: "202630",
      examType: "Final",
      date: addCalendarDays(today, 17),
      startTime: "19:00",
      endTime: "21:00",
      durationMinutes: 120,
      availability: "Fixed Duration",
      location: "Fieldhouse (FH)",
      rows: "30-42",
      delivery: "in_person",
      alternate: false,
      sourceIds: [sStatOutline],
    },
  ];

  const tr = (
    termCode: string,
    termLabel: string,
    courseCode: string,
    section: string,
    title: string,
    finalGrade: string,
    qualityPoints: number,
  ): TranscriptCourse => ({
    termCode,
    termLabel,
    courseCode,
    section,
    title,
    finalGrade,
    attemptedCredits: 0.5,
    earnedCredits: 0.5,
    gpaHours: 0.5,
    qualityPoints,
  });

  // 4 completed terms × 5 half-credit courses = 10.0 earned credits, 105.0 quality points (10.50 CGPA).
  const transcript: TranscriptCourse[] = [
    tr("202610", "Winter 2026", "COMP 2402", "A", "Abstract Data Types and Algorithms", "A", 5.5),
    tr(
      "202610",
      "Winter 2026",
      "COMP 2404",
      "B",
      "Introduction to Software Engineering",
      "A-",
      5.0,
    ),
    tr("202610", "Winter 2026", "COMP 3008", "A", "Human-Computer Interaction", "A", 5.5),
    tr("202610", "Winter 2026", "COMP 3203", "A", "Principles of Computer Networks", "A-", 5.0),
    tr("202610", "Winter 2026", "ECON 1001", "D", "Introduction to Microeconomics", "A+", 6.0),
    tr("202530", "Fall 2025", "COMP 2401", "A", "Introduction to Systems Programming", "B+", 4.5),
    tr(
      "202530",
      "Fall 2025",
      "MATH 1104",
      "C",
      "Linear Algebra for Engineering or Science",
      "A+",
      6.0,
    ),
    tr("202530", "Fall 2025", "COMP 2406", "A", "Fundamentals of Web Applications", "A", 5.5),
    tr("202530", "Fall 2025", "COMP 2804", "B", "Discrete Structures II", "A-", 5.0),
    tr("202530", "Fall 2025", "PSYC 1001", "A", "Introduction to Psychology I", "A", 5.5),
    tr("202510", "Winter 2025", "COMP 1406", "A", "Introduction to Computer Science II", "A", 5.5),
    tr("202510", "Winter 2025", "COMP 1805", "B", "Discrete Structures I", "A-", 5.0),
    tr("202510", "Winter 2025", "MATH 2007", "A", "Elementary Calculus II", "B+", 4.5),
    tr(
      "202510",
      "Winter 2025",
      "SYSC 2006",
      "C",
      "Foundations of Imperative Programming",
      "A",
      5.5,
    ),
    tr(
      "202510",
      "Winter 2025",
      "HIST 1301",
      "A",
      "Conflict and Change in Early Canadian History",
      "A-",
      5.0,
    ),
    tr("202430", "Fall 2024", "COMP 1405", "A", "Introduction to Computer Science I", "A+", 6.0),
    tr("202430", "Fall 2024", "MATH 1007", "B", "Elementary Calculus I", "A-", 5.0),
    tr("202430", "Fall 2024", "CGSC 1001", "A", "Mysteries of the Mind", "A", 5.5),
    tr("202430", "Fall 2024", "PHYS 1007", "A", "Elementary University Physics I", "B+", 4.5),
    tr("202430", "Fall 2024", "FYSM 1004", "A", "Literature, Genre, Context", "A-", 5.0),
  ];

  const profile: StudentProfile = {
    program: "Bachelor of Computer Science Honours",
    level: "Undergraduate",
    major: "Computer Science",
    concentration: "Software Engineering",
    college: "Faculty of Science",
    campus: "Main Campus",
    academicStanding: "Good Standing",
    cumulativeGpa: 10.5,
    gpaScale: 12,
    totalEarnedCredits: 10.0,
    registrationWindows: [],
  };

  const degreeAudit: DegreeAuditSummary = {
    program: "Bachelor of Computer Science Honours (Demo)",
    catalogYear: "2024-2025",
    runDate: today,
    overallGpa: 10.5,
    majorGpa: 10.2,
    earnedCredits: 10.0,
    inProgressCredits: 2.0,
    requiredCredits: 20.0,
    requirements: [
      {
        title: "Core Computer Science (2000-level)",
        status: "complete",
        earnedCredits: 3.0,
        requiredCredits: 3.0,
        remainingCourses: [],
      },
      {
        title: "Upper-Year Core (COMP 3000, 3004, 3005, 3007, 3804)",
        status: "in_progress",
        earnedCredits: 1.0,
        requiredCredits: 2.5,
        summary: "NEEDS 1.5 credits (COMP 3005 in progress)",
        remainingCourses: ["COMP 3000", "COMP 3004", "COMP 3007", "COMP 3804"],
      },
      {
        title: "Breadth Electives (Arts, Humanities, Social Sciences)",
        status: "incomplete",
        earnedCredits: 1.5,
        requiredCredits: 3.0,
        summary: "NEEDS 1.5 credits (PHIL 2001 in progress)",
        remainingCourses: ["Any 1.0 credit Arts/Social Sciences elective"],
      },
    ],
  };

  return {
    revision: 1,
    origin: "demo",
    universityId: "carleton",
    termLabel: "Fall 2026 (Demo)",
    courses,
    assessments,
    meetings,
    exams,
    transcript,
    holds: [],
    profile,
    degreeAudit,
    tasks,
    announcements,
    changes,
    sources,
    connections: [
      {
        provider: "brightspace",
        universityId: "carleton",
        state: "disconnected",
        courseCount: 0,
      },
      {
        provider: "banner_sis",
        universityId: "carleton",
        state: "disconnected",
        courseCount: 0,
      },
      {
        provider: "uachieve_audit",
        universityId: "carleton",
        state: "disconnected",
        courseCount: 0,
      },
    ],
  };
}
