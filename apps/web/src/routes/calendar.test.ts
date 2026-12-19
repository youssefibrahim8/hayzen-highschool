import { describe, expect, it } from "vitest";
import { nextCalendarTabView, readCalendarOffset, writeCalendarOffset } from "./calendar";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    size: () => map.size,
  };
}

describe("calendar offset persistence", () => {
  it("persists per-view offsets and clears storage when reset to zero", () => {
    const store = memoryStorage();
    expect(readCalendarOffset("week", store)).toBe(0);

    writeCalendarOffset("week", 2, store);
    writeCalendarOffset("month", -1, store);
    expect(readCalendarOffset("week", store)).toBe(2);
    expect(readCalendarOffset("month", store)).toBe(-1);
    expect(readCalendarOffset("agenda", store)).toBe(0);

    writeCalendarOffset("week", 0, store);
    expect(readCalendarOffset("week", store)).toBe(0);
    expect(store.size()).toBe(1);
  });

  it("ignores non-integer or out-of-range stored values", () => {
    const store = memoryStorage();
    store.setItem("hayzen.calendar.offset.week", "NaN");
    store.setItem("hayzen.calendar.offset.month", "99999");
    store.setItem("hayzen.calendar.offset.agenda", "1.5");
    expect(readCalendarOffset("week", store)).toBe(0);
    expect(readCalendarOffset("month", store)).toBe(0);
    expect(readCalendarOffset("agenda", store)).toBe(0);
  });
});

describe("nextCalendarTabView", () => {
  it("cycles views with ArrowRight, ArrowLeft, Home, and End", () => {
    expect(nextCalendarTabView("week", "ArrowRight")).toBe("month");
    expect(nextCalendarTabView("month", "ArrowRight")).toBe("agenda");
    expect(nextCalendarTabView("agenda", "ArrowRight")).toBe("week");
    expect(nextCalendarTabView("week", "ArrowLeft")).toBe("agenda");
    expect(nextCalendarTabView("agenda", "Home")).toBe("week");
    expect(nextCalendarTabView("week", "End")).toBe("agenda");
    expect(nextCalendarTabView("week", "Tab")).toBeNull();
  });
});
