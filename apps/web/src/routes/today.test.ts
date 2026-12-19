import type { IsoDate, Task } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { partitionTasks } from "./today";

function makeTask(partial: Omit<Partial<Task>, "id"> & { id: string; title: string }): Task {
  return {
    done: false,
    createdAt: "2026-12-10T12:00:00.000Z",
    ...partial,
    id: partial.id as Task["id"],
  };
}

describe("partitionTasks", () => {
  it("separates open and completed tasks with due-soonest open order and most-recently-completed done order", () => {
    const tasks: Task[] = [
      makeTask({
        id: "t_done_old",
        title: "Old done",
        done: true,
        completedAt: "2026-12-15T10:00:00.000Z",
      }),
      makeTask({
        id: "t_open_nodue",
        title: "No due date",
        createdAt: "2026-12-12T10:00:00.000Z",
      }),
      makeTask({
        id: "t_open_soon",
        title: "Due soon",
        due: {
          instant: "2026-12-19T22:00:00.000Z",
          date: "2026-12-19" as IsoDate,
          tz: "America/Toronto",
          dateOnly: false,
        },
      }),
      makeTask({
        id: "t_done_new",
        title: "Just completed",
        done: true,
        completedAt: "2026-12-18T18:00:00.000Z",
      }),
    ];

    const { open, done } = partitionTasks(tasks);
    expect(open.map((t) => t.id)).toEqual(["t_open_soon", "t_open_nodue"]);
    expect(done.map((t) => t.id)).toEqual(["t_done_new", "t_done_old"]);
  });
});
