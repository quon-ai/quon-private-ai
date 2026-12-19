/**
 * Ports of the extension's test servers, from scripts/session-env.sh in the
 * repository root: each checkout gets its own, so two can run the suite at once.
 * An environment variable of the same name wins.
 *
 *   node scripts/ports.mjs real     prints one port, for the shell scripts
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const derived = Object.fromEntries(
  execFileSync("bash", [resolve(HERE, "../../scripts/session-env.sh")], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i), line.slice(i + 1)];
    }),
);
const port = (name) => Number(process.env[name] ?? derived[name]);

export const ports = {
  site: port("QUON_EXT_SITE_PORT"),
  backend: port("QUON_EXT_BACKEND_PORT"),
  real: port("QUON_EXT_REAL_PORT"),
  probe: port("QUON_EXT_PROBE_PORT"),
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const value = ports[process.argv[2]];
  if (!value) {
    console.error(`usage: ports.mjs ${Object.keys(ports).join("|")}`);
    process.exit(2);
  }
  console.log(value);
}
