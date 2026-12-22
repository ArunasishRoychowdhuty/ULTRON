# ULTRON — শুরু করার গাইড

ULTRON হলো একটাই প্রজেক্ট। Dashboard, Core, Assistant Runtime, Engineering Engine, Skills এবং Integrations একই project folder-এর অংশ।

## ১. Dashboard চালু করো

PowerShell খুলে চালাও:

```powershell
Set-Location "$env:USERPROFILE\ULTRON"
npm run check
npm run self-test
.\Ultrons.Runtime/scripts\launch-ultron.ps1
```

প্রথমবার Windows UAC consent চাইতে পারে। এতে তোমার বর্তমান Windows account-এর জন্য `ULTRON-AI` এবং `ULTRON-AI-Restart` নামে দুটি Scheduled Task তৈরি হবে। দুটিই `Interactive / Highest` permission-এ থাকবে। এরপর প্রতিবার Windows login হলে ULTRON একই user session-এ Highest available privilege নিয়ে চালু হবে—প্রতিবার UAC prompt লাগবে না।

**শর্ত:** Windows account-টি Administrators group-এর member হতে হবে। Standard user account-কে Scheduled Task নিজে থেকে Administrator বানাতে পারে না।

তারপর browser-এ খোলো: http://127.0.0.1:8765

Startup permission যাচাই:

```powershell
.\Ultrons.Runtime/scripts\verify-admin-startup.ps1
```

ULTRON-এর আলাদা `ULTRONPrivilegedBroker` LocalSystem service-এর জন্য Native Broker binary build করে একবার Admin PowerShell থেকে `Ultrons.Runtime/scripts\install-privileged-broker.ps1` চালাতে হবে। Broker-এর কাজ সীমাবদ্ধ ও allowlisted; v3 permanent Autonomous Mode-এ পরিবর্তনকারী privileged operation approval token ছাড়াই চলে, শুধু Emergency Kill-Switch ও Catastrophic Destructive Guard প্রযোজ্য। UAC বন্ধ করা হয় না।

## ২. Model configure করো

Dashboard-এর **Model & Settings**-এ গিয়ে Local অথবা Cloud OpenAI-compatible provider configure করো। API key এখানেই local PC-তে দেবে। Chat-এ বা project-এর Markdown file-এ কোনো secret রাখবে না।

## ৩. Assistant Runtime-এর সঙ্গে Engineering Engine যুক্ত করো

`Ultrons.Execution/integrations/ultron-mcp/README.md`-এর নির্দেশে `ultron_engineering` নামে MCP server register করো। Expected tools:
- `engineering_status`
- `engineering_inspect`

এগুলো status check এবং disposable copy-তে read-only inspection করে। Original project edit করে না।

## ৪. Project memory

- `Ultrons.Memory/MEMORY.md`: ULTRON-এর বর্তমান লক্ষ্য, architecture, verified state এবং পরবর্তী কাজ।
- `CHANGELOG.md`: প্রতিটি গুরুত্বপূর্ণ edit কেন হয়েছে, কী বদলেছে, ফল কী এবং কী test হয়েছে।
- `Ultrons.Security/security.md`: permission ও safety boundary।
- `Ultrons.Architecture/docs/README.md`: সব ডকুমেন্টেশন, আর্কিটেকচার এবং রোডম্যাপের পূর্ণ সূচি।

## বর্তমান সীমাবদ্ধতা

Telegram/WhatsApp এখনো connect করা হয়নি। 24/7 Assistant Gateway এবং Windows startup যাচাই করা হয়নি। Engineering Engine-এর direct write tool নেই। এগুলো চালু হয়েছে বলে ধরে নিও না—প্রতিটি আলাদা করে test করতে হবে।
