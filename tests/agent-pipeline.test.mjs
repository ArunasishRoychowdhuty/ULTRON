import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-pipeline-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { saveProviderConfig } = await import("../core/model-router/providers.mjs");
const { ensureStore, readJson } = await import("../core/memory/store.mjs");
const { closeMemoryDb } = await import("../core/memory/memory-db.mjs");
const { runMultiAgentTask } = await import("../core/orchestrator/agents.mjs");

await ensureStore();
const server=http.createServer(async(req,res)=>{
  let body="";for await(const chunk of req)body+=chunk;
  const data=JSON.parse(body||"{}");
  const system=(data.messages||[]).find(x=>x.role==="system")?.content||"";
  const label=system.includes("planning specialist")?"Planner":
    system.includes("research specialist")?"Researcher":
    system.includes("engineering specialist")?"Engineer":
    system.includes("independent reviewer")?"Reviewer":"Synthesizer";
  const engineerAlreadyUsedTool=(data.messages||[]).some(x=>x.role==="tool");
  let message;
  if(label==="Engineer"&&!engineerAlreadyUsedTool&&Array.isArray(data.tools)&&data.tools.some(x=>x.function?.name==="propose_file_change")){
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
    cloud:{apiBase:"http://127.0.0.1:"+port+"/v1",model:"mock-model",apiKey:"MOCK-ONLY"},
    local:{apiBase:"http://127.0.0.1:11434/v1",model:"",apiKey:""}
  });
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
  assert.equal(changes.items.find(x=>x.id===proposalId)?.status,"pending","Proposal must require owner approval.");
  console.log("PASS: ULTRON Planner -> Researcher -> Engineer -> staged approval proposal -> Reviewer -> Synthesizer.");
}finally{
  closeMemoryDb();
  server.close();
  await fs.rm(tmpDataDir,{recursive:true,force:true}).catch(()=>{});
}
