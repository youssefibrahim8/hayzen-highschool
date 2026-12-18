import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { initialize, sql, save, stats, universities } from "./store.mjs";
import { AnalyticsReport } from "./telemetry.ts";

try {
  await initialize();
  await sql.begin(async (tx) => {
    for (const name of ["active", "campus", "receipts", "totals", "directory"]) {
      await tx`create temp table ${tx(name)} (like metrics.${tx(name)} including all) on commit drop`;
    }
    const id = randomUUID();
    const report = AnalyticsReport.parse({
      kind: "active",
      id,
      platform: "win32",
      version: "1.0.0",
      companion: false,
    });
    await save(report, tx);
    await save({ ...report, companion: true }, tx);
    const sync = AnalyticsReport.parse({
      kind: "sync",
      id: randomUUID(),
      school: "carleton",
      ok: 1,
      failed: 0,
      reauth: 0,
      ms: 20,
    });
    await save(sync, tx);
    await save(sync, tx);
    await save({ ...sync, id: randomUUID() }, tx);
    const s = await stats(tx);
    assert.equal(s.activity.today, "1");
    assert.equal(s.activity.companion, "1");
    assert.equal(s.metrics[0].values.ok, 2);
    assert.equal(s.metrics[0].values.ms, 40);
    await tx`insert into directory select date_trunc('month',current_date)-interval '1 month',school,n
      from (values ('carleton',19),('uottawa',29)) as x(school,n)`;
    const visible = await universities(tx);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].installs, 20);
    assert.equal(AnalyticsReport.safeParse({ ...report, prompt: "excluded" }).success, false);
  });
  console.log("Passed isolated aggregation, duplicate delivery, privacy and publication checks.");
} finally {
  await sql.end();
}
