from pathlib import Path
import re

ROOT = Path("/home/arun/ultron")
p = ROOT / "Ultrons.Execution/missions/mission-supervisor.mjs"
s = p.read_text()

anchor = '''  const isMissionCancelled = () => {
    if (controller.signal.aborted) return true;
    const live = getMission(missionId);
    return !live || live.status === "cancelled";
  };'''
helper = anchor + '''

  const finishCancelled = async (node = null, checkpointError = "") => {
    if (node) {
      saveNodeCheckpoint(missionId, node.nodeId, "interrupted", {
        error: checkpointError,
        cancelledAt: nowIso()
      });
    }
    const cancelled = getMission(missionId);
    await syncMissionToTasksJson(cancelled);
    return { status: "cancelled", mission: cancelled, executed, skipped };
  };'''
if s.count(anchor) != 1:
    raise RuntimeError("mission cancel helper insertion anchor mismatch")
s = s.replace(anchor, helper)

old_top = '''        const cancelledMission = getMission(missionId);
        await syncMissionToTasksJson(cancelledMission);
        return { status: "cancelled", mission: cancelledMission, executed, skipped };'''
if s.count(old_top) != 1:
    raise RuntimeError("top cancellation result block count mismatch")
s = s.replace(old_top, "        return await finishCancelled();")

old_before = '''          saveNodeCheckpoint(missionId, node.nodeId, "interrupted", { error: "Mission cancelled before completing node.", cancelledAt: nowIso() });
          const cm = getMission(missionId);
          await syncMissionToTasksJson(cm);
          return { status: "cancelled", mission: cm, executed, skipped };'''
if s.count(old_before) != 1:
    raise RuntimeError("before-node cancellation block count mismatch")
s = s.replace(old_before, '          return await finishCancelled(node, "Mission cancelled before completing node.");')

old_during = '''          saveNodeCheckpoint(missionId, node.nodeId, "interrupted", { error: "Mission cancelled during execution.", cancelledAt: nowIso() });
          const cm = getMission(missionId);
          await syncMissionToTasksJson(cm);
          return { status: "cancelled", mission: cm, executed, skipped };'''
if s.count(old_during) != 1:
    raise RuntimeError("during-node cancellation block count mismatch")
s = s.replace(old_during, '          return await finishCancelled(node, "Mission cancelled during execution.");')

pattern = re.compile(
    r'(?m)^([ ]*)const cm = getMission\(missionId\);\n'
    r'\1await syncMissionToTasksJson\(cm\);\n'
    r'\1return \{ status: "cancelled", mission: cm, executed, skipped \};$'
)
s, n = pattern.subn(lambda m: m.group(1) + "return await finishCancelled();", s)
if n != 4:
    raise RuntimeError(f"simple cancellation result blocks expected 4 after node blocks, got {n}")
p.write_text(s)
print("EDIT mission-supervisor.mjs: centralized all seven cancellation response paths")

py = ROOT / "Ultrons.Execution/engines/linux-native/linux_agent.py"
t = py.read_text()
function_anchor = '''def cmd_uia_action(args: dict[str, Any]) -> dict[str, Any]:'''
helper_fn = '''def _uia_action_response(
    ok: bool,
    action: str,
    matched_action: str,
    available_actions: list[str],
    hwnd: int,
    target: dict[str, Any],
    **details: Any,
) -> dict[str, Any]:
    return {
        "ok": bool(ok),
        "backend": "linux_atspi2",
        "action": action,
        "matchedAction": matched_action,
        "availableActions": available_actions,
        "hwnd": hwnd,
        "target": target,
        **details,
    }


'''
if t.count(function_anchor) != 1:
    raise RuntimeError("AT-SPI helper insertion anchor mismatch")
t = t.replace(function_anchor, helper_fn + function_anchor)

replacements = [
('''        return {
            "ok": True,
            "backend": "linux_atspi2",
            "action": action,
            "matchedAction": "already_expanded",
            "availableActions": avail_names,
            "hwnd": resolved_hwnd,
            "target": target,
            "beforeState": before_state,
            "afterState": before_state,
            "postcondition": {"verified": True, "detail": "Already in expanded state."},
        }''',
'''        return _uia_action_response(
            True, action, "already_expanded", avail_names, resolved_hwnd, target,
            beforeState=before_state,
            afterState=before_state,
            postcondition={"verified": True, "detail": "Already in expanded state."},
        )'''),
('''        return {
            "ok": True,
            "backend": "linux_atspi2",
            "action": action,
            "matchedAction": "already_collapsed",
            "availableActions": avail_names,
            "hwnd": resolved_hwnd,
            "target": target,
            "beforeState": before_state,
            "afterState": before_state,
            "postcondition": {"verified": True, "detail": "Already in collapsed state."},
        }''',
'''        return _uia_action_response(
            True, action, "already_collapsed", avail_names, resolved_hwnd, target,
            beforeState=before_state,
            afterState=before_state,
            postcondition={"verified": True, "detail": "Already in collapsed state."},
        )'''),
('''        return {
            "ok": False,
            "backend": "linux_atspi2",
            "action": action,
            "matchedAction": resolved["name"],
            "availableActions": avail_names,
            "hwnd": resolved_hwnd,
            "target": target,
            "error": str(exc),
        }''',
'''        return _uia_action_response(
            False, action, resolved["name"], avail_names, resolved_hwnd, target,
            error=str(exc),
        )'''),
('''        return {
            "ok": False,
            "backend": "linux_atspi2",
            "action": action,
            "matchedAction": resolved["name"],
            "availableActions": avail_names,
            "hwnd": resolved_hwnd,
            "target": target,
            "beforeState": before_state,
            "error": f"AT-SPI action '{resolved['name']}' returned false.",
        }''',
'''        return _uia_action_response(
            False, action, resolved["name"], avail_names, resolved_hwnd, target,
            beforeState=before_state,
            error=f"AT-SPI action '{resolved['name']}' returned false.",
        )'''),
('''    return {
        "ok": verified,
        "backend": "linux_atspi2",
        "action": action,
        "matchedAction": resolved["name"],
        "availableActions": avail_names,
        "hwnd": resolved_hwnd,
        "target": target,
        "beforeState": before_state,
        "afterState": after_state,
        "postcondition": {"verified": verified, "detail": detail},
        **({} if verified else {"error": detail}),
    }''',
'''    return _uia_action_response(
        verified, action, resolved["name"], avail_names, resolved_hwnd, target,
        beforeState=before_state,
        afterState=after_state,
        postcondition={"verified": verified, "detail": detail},
        **({} if verified else {"error": detail}),
    )''')
]
for old, new in replacements:
    n = t.count(old)
    if n != 1:
        raise RuntimeError(f"AT-SPI response block expected once, found {n}: {old[:70]!r}")
    t = t.replace(old, new)
py.write_text(t)
print("EDIT linux_agent.py: consolidated five AT-SPI result envelopes")
print("DONE")
