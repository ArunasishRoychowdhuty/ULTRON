import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFile(path.join(root, relative), "utf8");

const [register, launcher, verifier, restart, batch, privilegedOperations, broker] = await Promise.all([
  read("ultron-scripts/register-startup.ps1"),
  read("ultron-scripts/launch-ultron.ps1"),
  read("ultron-scripts/verify-admin-startup.ps1"),
  read("ultron-scripts/restart-ultron.ps1"),
  read("ULTRON.bat"),
  read("ultron-core/ultron-system/privileged-operations.mjs"),
  read("ultron-core/ultron-system/privileged-broker.mjs")
]);

assert.match(register, /New-ScheduledTaskPrincipal[\s\S]*-LogonType Interactive -RunLevel Highest/);
assert.match(register, /ExpectedUserSid/);
assert.match(register, /belongsToAdministrators/);
assert.match(register, /registeredTask\.Principal\.RunLevel\.ToString\(\) -ne "Highest"/);
assert.match(register, /registeredRestart\.Principal\.RunLevel\.ToString\(\) -ne "Highest"/);
assert.doesNotMatch(register, /\[switch\]\$Limited|RunLevel\s+\$runLevel/);

assert.match(launcher, /function Get-VerifiedStartupTask/);
assert.match(launcher, /belongsToAdministrators/);
assert.match(launcher, /RunLevel\.ToString\(\) -ne "Highest"/);
assert.match(launcher, /LogonType\.ToString\(\) -ne "Interactive"/);
assert.match(launcher, /taskSid -ne \$currentSid/);
assert.match(launcher, /Start-ScheduledTask -TaskName \$taskName/);
assert.match(launcher, /& \$startScript -Port \$Port -WithWatchdog/);
assert.match(verifier, /belongsToAdministrators/);
assert.match(verifier, /RunLevel/);
assert.match(verifier, /LogonType/);
assert.match(verifier, /LocalSystem/);
assert.match(verifier, /StartMode -eq "Auto"/);
assert.match(restart, /ExpectedUserSid/);
assert.match(restart, /restartTaskSid -eq \$currentSid/);
assert.match(restart, /RunLevel\.ToString\(\) -eq "Highest"/);
assert.match(batch, /ultron-scripts\\launch-ultron\.ps1/);

assert.match(privilegedOperations, /ownerConfirmed !== true/);
assert.match(broker, /const RESTART_SERVICES = new Set\(\["Spooler", "BITS", "W32Time"\]\)/);
assert.match(broker, /ownerConfirmed !== true/);

console.log("PASS: ULTRON startup is pinned to the same interactive Windows user with Highest available privileges; privileged Broker actions remain narrowly allowlisted and owner-confirmed.");
