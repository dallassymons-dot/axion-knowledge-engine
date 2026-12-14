import { execFileSync } from "node:child_process";

// Reuse Dashboard's disposable SQL corpus loader and actual retrieval function.
const [loader, benchmark] = process.argv.slice(2);
if (!loader || !benchmark) throw new Error("Dashboard replay loader and benchmark paths required");
const template = execFileSync(process.execPath, [loader, benchmark], { encoding: "utf8" });
if (!template.includes("'limit',20") || !template.includes("rollback;")) throw new Error("Unexpected Dashboard replay revision");
// D7.1 applies the requested limit after computing the same deterministic ordering.
console.log(template.replace("set local search_path=public,extensions;",
  "set local search_path=public,extensions; set local jit=off;").replace("rollback;", `
  select jsonb_build_object('case',label,'limit',l,'keys',coalesce(ids[1:l],'{}'))
  from actual cross join (values (8),(12),(16),(20)) as limits(l) order by l,label;
  rollback;`));
