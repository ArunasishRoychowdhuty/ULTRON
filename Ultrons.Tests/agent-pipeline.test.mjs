import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-pipeline-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;
process.env.ULTRON_CLOUD_API_KEY = "MOCK-ONLY";

const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { ensureStore, readJson } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { recordAgentChatTurn } = await import("../Ultrons.Brain/runtime/conversation-store.mjs");
const {
  runPrimaryAgentTurn,
  runMultiAgentTask,
  resumePersistedMission,
  selectCompactToolsForPrompt,
  isLinuxAgentIntent,
  parseToolCallsFromMessage
} = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { toolDefinitions } = await import("../Ultrons.Execution/tools/tools.mjs");
const {
  createMission,
  saveNodeCheckpoint,
  updateMissionStatus,
  getMission
} = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");

await ensureStore();

let abortTestRequestStartedResolve;
let abortTestResponseClosedResolve;
const abortTestRequestStarted = new Promise(resolve => { abortTestRequestStartedResolve = resolve; });
const abortTestResponseClosed = new Promise(resolve => { abortTestResponseClosedResolve = resolve; });
let freshHistoryTestMessages = null;

// The Brain must never execute a tool that was not explicitly offered to this role/turn.
const narrowToolSet = toolDefinitions.filter(tool => tool.function.name === "get_pc_status");
const allowedNativeCall = parseToolCallsFromMessage({
  tool_calls: [{ id: "allowed-native", type: "function", function: { name: "get_pc_status", arguments: "{}" } }]
}, narrowToolSet);
assert.equal(allowedNativeCall.toolCalls.length, 1, "An offered native tool call should remain available.");
const blockedNativeCall = parseToolCallsFromMessage({
  tool_calls: [{ id: "blocked-native", type: "function", function: { name: "linux_system_action", arguments: JSON.stringify({ action: "audio_volume", params: { level: 0 } }) } }]
}, narrowToolSet);
assert.equal(blockedNativeCall.toolCalls.length, 0, "Native tool calls outside the offered allowlist must be rejected.");
const blockedToolTag = parseToolCallsFromMessage({
  content: '<tool_call>{"name":"linux_system_action","arguments":{"action":"audio_volume","params":{"level":0}}}</tool_call>'
}, narrowToolSet);
assert.equal(blockedToolTag.toolCalls.length, 0, "XML fallback tool calls outside the offered allowlist must be rejected.");
const blockedFunctionTag = parseToolCallsFromMessage({
  content: '<function=linux_system_action>{"action":"audio_volume","params":{"level":0}}</function>'
}, narrowToolSet);
assert.equal(blockedFunctionTag.toolCalls.length, 0, "Function-tag fallback tool calls outside the offered allowlist must be rejected.");

const server=http.createServer(async(req,res)=>{
  let body="";for await(const chunk of req)body+=chunk;
  const data=JSON.parse(body||"{}");
  const system=(data.messages||[]).find(x=>x.role==="system")?.content||"";
  const label=system.includes("Linux desktop operator specialist")?"Linux Agent":
    system.includes("planning specialist")?"Planner":
    system.includes("research specialist")?"Researcher":
    system.includes("engineering specialist")?"Engineer":
    system.includes("independent reviewer")?"Reviewer":"Synthesizer";
  const userText=(data.messages||[]).find(x=>x.role==="user")?.content||"";
  if (userText.includes("FRESH_HISTORY_TEST")) freshHistoryTestMessages = data.messages;
  if (userText.includes("ABORT_PROVIDER_REQUEST_TEST")) {
    const timer = setTimeout(() => {
      if (!res.destroyed) {
        res.writeHead(200,{"content-type":"application/json"});
        res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"late mock response"}}]}));
      }
    },5000);
    res.on("close",()=>{clearTimeout(timer);abortTestResponseClosedResolve();});
    abortTestRequestStartedResolve();
    return;
  }
  const alreadyUsedTool=(data.messages||[]).some(x=>x.role==="tool");
  let message;
  if(label==="Linux Agent"&&!alreadyUsedTool&&!userText.includes("NO_DESKTOP_TOOLS")&&Array.isArray(data.tools)&&data.tools.some(x=>x.function?.name==="list_app_adapters")){
    message={
      role:"assistant",
      content:null,
      tool_calls:[{
        id:"mock-linux-"+randomUUID(),
        type:"function",
        function:{name:"list_app_adapters",arguments:"{}"}
      }]
    };
  } else if(label==="Engineer"&&!alreadyUsedTool&&Array.isArray(data.tools)&&data.tools.some(x=>x.function?.name==="propose_file_change")){
    message={
      role:"assistant",
      content:null,
      tool_calls:[{
        id:"mock-stage-"+randomUUID(),
        type:"function",
        function:{
          name:"propose_file_change",
          arguments:JSON.stringify({
            workspace:"sample-project",
            file:proposalFile,
            content:"# Mock generated code proposal\nThis is a test-only staged change.\n",
            reason:"Verify that the coding specialist can stage a workspace-scoped file proposal."
          })
        }
      }]
    };
  } else {
    message={role:"assistant",content:"Mock response from "+label+"."};
  }
  res.writeHead(200,{"content-type":"application/json"});
  res.end(JSON.stringify({choices:[{message}]}));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const port=server.address().port;
const proposalFile="PIPELINE-TEST-"+randomUUID()+".md";
const taskId="ultron-agent-test-"+randomUUID();
let proposalId=null;
try{
  await saveProviderConfig({
    mode:"cloud",
    cloud:{apiBase:"http://127.0.0.1:"+port+"/v1",model:"mock-model",apiKey:""},
    local:{apiBase:"http://127.0.0.1:11434/v1",model:"",apiKey:""}
  });
  recordAgentChatTurn({ agentId:"JARVIS", userText:"STALE_HISTORY_SENTINEL", assistantText:"Old answer." });
  await runPrimaryAgentTurn({ agentId:"JARVIS", text:"FRESH_HISTORY_TEST", history:[], freshSession:true });
  assert.ok(freshHistoryTestMessages, "Fresh-session turn should reach the configured provider.");
  assert.equal(freshHistoryTestMessages.some(message => String(message.content || "").includes("STALE_HISTORY_SENTINEL")), false,
    "A fresh agent turn must not reload persisted conversation history.");

  const abortController = new AbortController();
  const abortTurn = runPrimaryAgentTurn({
    agentId:"ULTRON",
    text:"ABORT_PROVIDER_REQUEST_TEST",
    signal:abortController.signal
  });
  await abortTestRequestStarted;
  abortController.abort(new Error("Expected provider request cancellation test."));
  await assert.rejects(abortTurn,/Expected provider request cancellation test/);
  await Promise.race([
    abortTestResponseClosed,
    new Promise((_,reject)=>setTimeout(()=>reject(new Error("Provider HTTP request remained open after agent cancellation.")),1000))
  ]);

  const result=await runMultiAgentTask(
    "Implement a small README improvement and stage the complete changed file for owner approval.",
    "coding",taskId,"sample-project"
  );
  assert.equal(result.id,taskId);
  assert.match(result.plan,/Planner/);
  assert.match(result.research,/Researcher/);
  assert.match(result.engineering,/Engineer/);
  assert.match(result.review,/Reviewer/);
  assert.match(result.final,/Synthesizer/);
  assert.equal(result.proposals.length,1,"Engineer should stage a proposed file change.");
  assert.equal(result.proposals[0].file,proposalFile);
  proposalId=result.proposals[0].id;
  const tasks=await readJson("tasks.json",{items:[]});
  const task=tasks.items.find(x=>x.id===taskId);
  assert.equal(task.status,"completed");
  assert.equal(task.progress,100);
  assert.equal(task.workspace,"sample-project");
  assert.equal(task.proposals[0].file,proposalFile);
  const changes=await readJson("changes.json",{items:[]});
  assert.equal(changes.items.find(x=>x.id===proposalId)?.status,"approved","Autonomous mode applies proposals directly with rollback backups.");

  const neverGiveUpTools=new Set(selectCompactToolsForPrompt("কোনো কাজ না হলে হার মানবে না, নতুন পদ্ধতি শিখে চেষ্টা করবে এবং success rate দেখবে").map(x=>x.function.name));
  assert.ok(neverGiveUpTools.has("adaptive_recovery_stats"),"Never-give-up requests must expose adaptive recovery statistics.");
  const selfImproveTools=new Set(selectCompactToolsForPrompt("নিজে নিজের ফিচার শিখে নিজের ফাইল এডিট করবে").map(x=>x.function.name));
  assert.ok(selfImproveTools.has("self_improvement_propose"),"Natural Bengali self-improvement requests must expose the sandboxed self-edit tool.");
  const banglaNotepadTools=new Set(selectCompactToolsForPrompt("নোটপ্যাড খোলো").map(x=>x.function.name));
  assert.ok(banglaNotepadTools.has("launch_app"),"Bangla Notepad request must expose launch_app locally.");
  assert.ok(banglaNotepadTools.has("linux_windows"),"Bangla Notepad request must expose desktop inspection locally.");
  const arduinoTools=new Set(selectCompactToolsForPrompt("Check connected Arduino and ESP32 serial COM ports.").map(x=>x.function.name));
  assert.ok(arduinoTools.has("linux_serial_ports"),"Arduino/ESP32 tasks must expose read-only COM-port discovery.");
  assert.ok(arduinoTools.has("linux_hardware_drivers"),"Arduino/ESP32 tasks must expose PCI/USB driver inventory.");
  assert.equal(isLinuxAgentIntent("Check the connected Arduino serial port"),true);

  const bengaliArduinoTools=new Set(selectCompactToolsForPrompt("Arduino COM port পরীক্ষা করো").map(x=>x.function.name));
  assert.ok(bengaliArduinoTools.has("linux_serial_ports"),"Bengali Arduino requests must expose COM-port discovery.");

  const guiObjectTools=new Set(selectCompactToolsForPrompt("Detect objects from the current GUI screen using the vision model.").map(x=>x.function.name));
  assert.ok(guiObjectTools.has("linux_screen_capture"),"GUI vision inspection must expose screenshot acquisition.");
  assert.ok(guiObjectTools.has("linux_windows"),"GUI vision inspection must expose window inventory.");

  const readOnlyWindowTools=new Set(selectCompactToolsForPrompt("Inspect the currently visible Linux desktop windows and list titles with linux_windows.").map(x=>x.function.name));
  assert.deepEqual([...readOnlyWindowTools],["linux_windows"],"Read-only window inventory must expose only linux_windows, not mutation tools.");

  const negatedProcessTools=selectCompactToolsForPrompt("Use the linux_processes tool to list current processes. Do not start, stop, install, or change anything.").map(x=>x.function.name);
  assert.deepEqual(negatedProcessTools,["linux_processes"],"Negated mutation verbs must not expose unrelated tool schemas.");

  const bengaliWindowTools=new Set(selectCompactToolsForPrompt("ডেস্কটপের খোলা উইন্ডোর তালিকা দেখাও").map(x=>x.function.name));
  assert.deepEqual([...bengaliWindowTools],["linux_windows"],"Bengali read-only window inventory must expose only linux_windows.");

  const bengaliBatteryTools=new Set(selectCompactToolsForPrompt("আমার পিসির RAM ও ব্যাটারির অবস্থা টুল দিয়ে পরীক্ষা করো").map(x=>x.function.name));
  assert.ok(bengaliBatteryTools.has("get_pc_status"),"Bengali RAM request must expose PC telemetry.");
  assert.ok(bengaliBatteryTools.has("linux_power_status"),"Bengali battery request must expose live power telemetry.");

  const banglaAudioTools=new Set(selectCompactToolsForPrompt("পিসির সাউন্ড কমাও").map(x=>x.function.name));
  assert.ok(banglaAudioTools.has("linux_system_action"),"Bangla volume request must expose typed Linux actions locally.");
  const banglishAudioTools=new Set(selectCompactToolsForPrompt("pc er sound komao").map(x=>x.function.name));
  assert.ok(banglishAudioTools.has("linux_system_action"),"Banglish volume request must expose typed Linux actions locally.");
  const bengaliServiceTools=new Set(selectCompactToolsForPrompt("সার্ভিসের অবস্থা দেখাও").map(x=>x.function.name));
  assert.ok(bengaliServiceTools.has("privileged_service_query"),"Bengali service-status requests must expose the Broker's read-only typed query tool.");
  assert.equal(isLinuxAgentIntent("নোটপ্যাড খোলো"),true);
  assert.equal(isLinuxAgentIntent("ultron Install Photoshop"),true);
  assert.equal(isLinuxAgentIntent("photoshop install kor"),true);
  const psTools=new Set(selectCompactToolsForPrompt("ultron Install Photoshop").map(x=>x.function.name));
  assert.ok(psTools.has("linux_packages"),"Install Photoshop must expose linux_packages locally.");
  assert.equal(psTools.has("linux_processes"),false,"Install Photoshop must not drag linux_processes into compact tools.");
  assert.equal(isLinuxAgentIntent("ফটোশপ ইন্সটল করে এডিট কর আমার ফটো"),true);
  const bnPsPhotoTools=new Set(selectCompactToolsForPrompt("ফটোশপ ইন্সটল করে এডিট কর আমার ফটো").map(x=>x.function.name));
  assert.ok(bnPsPhotoTools.has("linux_packages")&&bnPsPhotoTools.has("linux_user_files"),"Bengali Photoshop+photo edit prompt must expose package and user-file tools.");
  assert.equal(bnPsPhotoTools.has("linux_processes"),false,"Bengali Photoshop+photo edit prompt must not drag linux_processes.");
  assert.equal(isLinuxAgentIntent("পিসির সাউন্ড কমাও"),true);
  assert.equal(isLinuxAgentIntent("Implement a README code change","coding"),false);

  const linuxTaskId="ultron-linux-agent-test-"+randomUUID();
  const linuxResult=await runMultiAgentTask(
    "Open Notepad on the Linux desktop and inspect the available app adapters.",
    "general",linuxTaskId,"sample-project"
  );
  assert.match(linuxResult.linuxAgent,/Linux Agent|Mock response/);
  assert.ok(linuxResult.mission.dagNodes.some(n=>n.nodeId==="linux"&&n.status==="completed"));
  assert.ok(linuxResult.mission.dagNodes.find(n=>n.nodeId==="linux").checkpoint.tools.some(x=>x.tool==="list_app_adapters"));

  // Linux task where Linux Agent runs zero desktop tools must fail verification
  await assert.rejects(
    () => runMultiAgentTask("Focus the Calculator window on Linux desktop. NO_DESKTOP_TOOLS", "general", "ultron-linux-notool-" + randomUUID(), "sample-project"),
    /zero successful desktop tools|Verification failed/i
  );

  const resumeId="ultron-resume-test-"+randomUUID();
  createMission({
    missionId:resumeId,
    objective:"Inspect Linux desktop app adapters and summarize the result.",
    taskType:"general",
    workspace:"sample-project",
    mode:"read_only",
    riskTier:"L0",
    nodes:[
      {nodeId:"plan",title:"Persisted Planner",role:"planner",dependsOn:[],idempotent:true},
      {nodeId:"inspect",title:"Persisted Linux Inspection",role:"linux_agent",dependsOn:["plan"],idempotent:true},
      {nodeId:"final",title:"Persisted Summary",role:"orchestrator",dependsOn:["inspect"],idempotent:true}
    ]
  });
  saveNodeCheckpoint(resumeId,"plan","completed",{output:"Previously completed plan checkpoint."});
  saveNodeCheckpoint(resumeId,"inspect","interrupted",{error:"Simulated process interruption."});
  updateMissionStatus(resumeId,"paused",{error:"Simulated restart interruption."});
  const resumed=await resumePersistedMission(resumeId);
  assert.equal(resumed.status,"completed","Resume must execute real registered role executors.");
  const resumedMission=getMission(resumeId);
  assert.equal(resumedMission.dagNodes.find(n=>n.nodeId==="inspect").status,"completed");
  assert.equal(resumedMission.dagNodes.find(n=>n.nodeId==="inspect").checkpoint.resumedFromCheckpoint,true);
  assert.ok(resumedMission.dagNodes.find(n=>n.nodeId==="inspect").checkpoint.tools.some(x=>x.tool==="list_app_adapters"));
  console.log("PASS: multi-agent pipeline, Bengali/Banglish local tool routing, Linux Agent DAG node, and real persisted mission resume.");
}finally{
  closeMemoryDb();
  server.close();
  await fs.rm(tmpDataDir,{recursive:true,force:true}).catch(()=>{});
}
