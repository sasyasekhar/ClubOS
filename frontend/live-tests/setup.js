import { execFileSync } from "node:child_process";
export default function setup() {
  process.env.CLUBOS_BROWSER_FIXTURES = execFileSync("python", ["-m", "frontend.live-tests.seed"], {encoding:"utf8"}).trim();
}
