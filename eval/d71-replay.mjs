import { execFileSync } from "node:child_process";

// Reuse Dashboard's disposable SQL corpus loader and actual retrieval function.
const [loader, benchmark] = process.argv.slice(2);
if (!loader || !benchmark) throw new Error("Dashboard replay loader and benchmark paths required");
const template = execFileSync(process.execPath, [loader, benchmark], { encoding: "utf8" });
if (!template.includes("'limit',20") || !template.includes("rollback;")) throw new Error("Unexpected Dashboard replay revision");
for (const limit of [8, 12, 16, 20]) {
  console.log(template.replace("'limit',20", `'limit',${limit}`).replace("rollback;", `
    select jsonb_build_object('case',label,'limit',${limit},'keys',coalesce(ids,'{}')) from actual order by label;
    rollback;`));
}
