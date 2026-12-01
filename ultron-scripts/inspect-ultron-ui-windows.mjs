import { executeTool } from "../ultron-core/ultron-tools/tools.mjs";
const result = await executeTool("windows_list", {});
console.log(JSON.stringify(result, null, 2));
