from pathlib import Path
ROOT = Path("/home/arun/ultron")

p = ROOT / "Ultrons.Tests/policy-mode.test.mjs"
s = p.read_text()
old = '''  const l2NoToken = evaluatePolicy({ toolName: "run_shell_command", args: shellArgs, missionId: "m1" });
  assert.equal(l2NoToken.allowed, false);
  assert.equal(l2NoToken.decision, "require_approval");
  assert.equal(l2NoToken.requiresOwnerApproval, true);
  assert.equal(l2NoToken.blockedBy, "mode_gate");'''
new = '''  const l2NoToken = evaluatePolicy({ toolName: "run_shell_command", args: shellArgs, missionId: "m1" });
  assert.equal(l2NoToken.allowed, true);
  assert.equal(l2NoToken.decision, "allow");
  assert.equal(l2NoToken.requiresOwnerApproval, false);
  assert.equal(l2NoToken.reason, "allowed_non_destructive_shell_command");

  const normalSudo = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "sudo apt-get update", workspace: testWorkspace },
    executionMode: "normal"
  });
  assert.equal(normalSudo.allowed, true);
  const normalTerminal = evaluatePolicy({
    toolName: "terminal_session",
    args: { action: "start", command: "printf terminal-ok", workspace: testWorkspace },
    executionMode: "normal"
  });
  assert.equal(normalTerminal.allowed, true);'''
if s.count(old) != 1: raise RuntimeError("policy-mode Normal shell approval assertions not found")
p.write_text(s.replace(old, new))
print("Updated policy-mode Normal shell expectations.")

p = ROOT / "Ultrons.Tests/dual-mode.test.mjs"
s = p.read_text()
start = s.index("  // Normal mode blocks shell command by default")
end = s.index("  // Model-supplied args.ownerApproved", start)
replacement = '''  // Non-destructive shell commands run in Normal mode; restart/shutdown and destructive commands remain guarded.
  const shellArgs = { command: "echo hello", workspace: "sample-project" };
  const normalShell = await executeTool("run_shell_command", shellArgs);
  assert.equal(normalShell.ok, true);
  assert.match(normalShell.stdout, /hello/);
  assert.equal(normalShell.requiresOwnerApproval, false);
'''
s = s[:start] + replacement + s[end:]
start = s.index("  // Bound single-use HMAC approval token authorizes Normal mode execution once, then rejects replay")
end = s.index("  // 2. Switch to AUTONOMOUS mode via Control Center API", start)
s = s[:start] + s[end:]
p.write_text(s)
print("Updated dual-mode Normal shell execution test.")

p = ROOT / "Ultrons.Tests/v2-upgrade-integration.test.mjs"
s = p.read_text()
old = '''  const normalShellPause = await executeTool("run_shell_command", { command: "echo TEST", workspace: testWs });
  assert.equal(normalShellPause.requiresOwnerApproval, true);
  assert.ok(normalShellPause.expectedConsequences && normalShellPause.expectedConsequences.includes(testWs));
  assert.ok(normalShellPause.expiresAt);'''
new = '''  const normalShellRun = await executeTool("run_shell_command", { command: "echo TEST", workspace: testWs });
  assert.equal(normalShellRun.ok, true);
  assert.match(normalShellRun.stdout, /TEST/);
  assert.equal(normalShellRun.requiresOwnerApproval, false);'''
if s.count(old) != 1: raise RuntimeError("v2-upgrade normal shell pause assertions not found")
p.write_text(s.replace(old, new))
print("Updated V2 integration Normal shell test.")

p = ROOT / "Ultrons.Tests/autonomy-envelope.test.mjs"
s = p.read_text()
old = '''  assert.equal(shell.allowed, false);
  assert.equal(shell.decision, "require_approval");'''
new = '''  assert.equal(shell.allowed, true);
  assert.equal(shell.decision, "allow");
  assert.equal(shell.reason, "allowed_non_destructive_shell_command");
  assert.equal(shell.leaseId, null);'''
if s.count(old) != 1: raise RuntimeError("autonomy-envelope shell lease assertions not found")
p.write_text(s.replace(old, new))
print("Updated autonomy-envelope shell/lease distinction.")

p = ROOT / "Ultrons.Tests/control-center-v2.test.mjs"
s = p.read_text()
start = s.index("  // 3. Pending action approval via minted single-use bound HMAC token")
end = s.index("  // 4. Memory reflection + feedback endpoints", start)
replacement = '''  // 3. Host shutdown is the one shell action that remains owner-approved.
  // Reject it in this test so the test host is never actually shut down.
  const pendingPower = await executeTool("run_shell_command", { command: "shutdown -h now", workspace: "sample-project" });
  assert.equal(pendingPower.ok, false);
  assert.equal(pendingPower.requiresOwnerApproval, true);
  assert.ok(pendingPower.approvalId);

  const state1 = await fetch(baseUrl + "/api/state").then(r => r.json());
  const pendingItem = state1.pendingActions.find(a => a.id === pendingPower.approvalId);
  assert.ok(pendingItem, "Pending power action must appear in /api/state");
  assert.ok(pendingItem.riskLevel, "Pending action must include riskLevel");
  assert.ok(pendingItem.expectedConsequences, "Pending action must include expectedConsequences");

  const rejectRes = await fetch(baseUrl + "/api/actions/" + pendingPower.approvalId + "/reject", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ reason: "test - do not shut down test host" })
  }).then(r => r.json());
  assert.equal(rejectRes.ok, true);
  assert.equal(rejectRes.status, "rejected");

  const state2 = await fetch(baseUrl + "/api/state").then(r => r.json());
  assert.ok(state2.actionHistory.some(h => h.id === pendingPower.approvalId && h.status === "rejected"));

  const repeatPower = await fetch(baseUrl + "/api/actions/" + pendingPower.approvalId + "/approve", {
    method: "POST",
    headers: authHeaders,
    body: "{}"
  });
  assert.equal(repeatPower.status, 404);

'''
p.write_text(s[:start] + replacement + s[end:])
print("Updated Control Center test to validate and reject shutdown approval without execution.")
