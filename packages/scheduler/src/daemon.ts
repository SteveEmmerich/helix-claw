import { Scheduler, makeNoopRunner } from "./scheduler.js";

const scheduler = new Scheduler({
  run: makeNoopRunner(),
  dbPath: process.env.HELIXCLAW_SCHEDULER_DB,
});

scheduler.start().then(() => {
  console.log("[helixclaw] scheduler started");
});
