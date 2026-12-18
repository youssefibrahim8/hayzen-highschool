import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Checks the Classroom parser's assumptions against Google's published API schema (a trimmed copy
 * of the v1 discovery document in ./fixtures). Fixture-based tests can only prove the parser agrees
 * with fixtures written by hand; this proves the field names, enums and units exist upstream.
 */
interface Prop {
  readonly type?: string;
  readonly $ref?: string;
  readonly enum?: ReadonlyArray<string>;
}
const doc = JSON.parse(
  readFileSync(new URL("./fixtures/classroom-discovery.subset.json", import.meta.url), "utf8"),
) as {
  readonly schemas: Record<string, { readonly properties: Record<string, Prop> }>;
};
const props = (schema: string) => doc.schemas[schema]!.properties;

/** Every field `packages/core/src/google-classroom.ts` reads, by schema. */
const FIELDS_READ: Record<string, ReadonlyArray<string>> = {
  Course: [
    "id",
    "name",
    "section",
    "room",
    "courseState",
    "alternateLink",
    "creationTime",
    "updateTime",
    "gradebookSettings",
  ],
  GradebookSettings: ["calculationType", "gradeCategories"],
  GradeCategory: ["id", "name", "weight"],
  CourseWork: [
    "id",
    "courseId",
    "title",
    "description",
    "state",
    "alternateLink",
    "creationTime",
    "updateTime",
    "dueDate",
    "dueTime",
    "maxPoints",
    "workType",
    "gradeCategory",
  ],
  Date: ["year", "month", "day"],
  TimeOfDay: ["hours", "minutes"],
  StudentSubmission: [
    "courseWorkId",
    "state",
    "late",
    "assignedGrade",
    "updateTime",
    "submissionHistory",
  ],
  SubmissionHistory: ["stateHistory"],
  StateHistory: ["state", "stateTimestamp"],
  Announcement: ["id", "text", "state", "alternateLink", "creationTime", "updateTime"],
  ListCoursesResponse: ["courses", "nextPageToken"],
  ListCourseWorkResponse: ["courseWork", "nextPageToken"],
  ListStudentSubmissionsResponse: ["studentSubmissions", "nextPageToken"],
  ListAnnouncementsResponse: ["announcements", "nextPageToken"],
};

describe("Classroom API schema (Google discovery document)", () => {
  it.each(Object.entries(FIELDS_READ))("%s has every field the parser reads", (schema, fields) => {
    const have = Object.keys(props(schema));
    expect(fields.filter((f) => !have.includes(f))).toEqual([]);
  });

  it("has the enum values the parser branches on", () => {
    expect(props("Course").courseState!.enum).toContain("ACTIVE");
    expect(props("GradebookSettings").calculationType!.enum).toEqual(
      expect.arrayContaining(["TOTAL_POINTS", "WEIGHTED_CATEGORIES"]),
    );
    expect(props("CourseWork").state!.enum).toContain("PUBLISHED");
    expect(props("CourseWork").workType!.enum).toEqual(
      expect.arrayContaining(["ASSIGNMENT", "SHORT_ANSWER_QUESTION", "MULTIPLE_CHOICE_QUESTION"]),
    );
    expect(props("StudentSubmission").state!.enum).toEqual(
      expect.arrayContaining(["NEW", "CREATED", "TURNED_IN", "RETURNED", "RECLAIMED_BY_STUDENT"]),
    );
    expect(props("StateHistory").state!.enum).toContain("TURNED_IN");
    expect(props("Announcement").state!.enum).toContain("PUBLISHED");
  });

  it("types numbers and nested objects the way the parser expects", () => {
    expect(props("CourseWork").maxPoints!.type).toBe("number");
    expect(props("StudentSubmission").assignedGrade!.type).toBe("number");
    // int32 weight (percent × 10,000), not a float percentage
    expect(props("GradeCategory").weight!.type).toBe("integer");
    expect(props("CourseWork").dueDate!.$ref).toBe("Date");
    expect(props("CourseWork").dueTime!.$ref).toBe("TimeOfDay");
    expect(props("CourseWork").gradeCategory!.$ref).toBe("GradeCategory");
    expect(props("Course").gradebookSettings!.$ref).toBe("GradebookSettings");
  });
});
