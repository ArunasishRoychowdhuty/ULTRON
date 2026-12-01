# ULTRON — শুরু করার গাইড

ULTRON হলো একটাই প্রজেক্ট। Dashboard, Core, Assistant Runtime, Engineering Engine, Skills এবং Integrations একই project folder-এর অংশ।

## ১. Dashboard চালু করো

PowerShell খুলে চালাও:

```powershell
Set-Location "$env:USERPROFILE\ULTRON"
npm run check
npm run self-test
.\ultron-scripts\start-ultron.ps1
```

তারপর browser-এ খোলো: http://127.0.0.1:8765

## ২. Model configure করো

Dashboard-এর **Model & Settings**-এ গিয়ে Local অথবা Cloud OpenAI-compatible provider configure করো। API key এখানেই local PC-তে দেবে। Chat-এ বা project-এর Markdown file-এ কোনো secret রাখবে না।

## ৩. Assistant Runtime-এর সঙ্গে Engineering Engine যুক্ত করো

`ultron-integrations/ultron-mcp/README.md`-এর নির্দেশে `ultron_engineering` নামে MCP server register করো। Expected tools:
- `engineering_status`
- `engineering_inspect`

এগুলো status check এবং disposable copy-তে read-only inspection করে। Original project edit করে না।

## ৪. Project memory

- `MEMORY.md`: ULTRON-এর বর্তমান লক্ষ্য, architecture, verified state এবং পরবর্তী কাজ।
- `CHANGELOG.md`: প্রতিটি গুরুত্বপূর্ণ edit কেন হয়েছে, কী বদলেছে, ফল কী এবং কী test হয়েছে।
- `ultron-docs/security.md`: permission ও safety boundary।
- `ultron-docs/README.md`: সব ডকুমেন্টেশন, আর্কিটেকচার এবং রোডম্যাপের পূর্ণ সূচি।

## বর্তমান সীমাবদ্ধতা

Telegram/WhatsApp এখনো connect করা হয়নি। 24/7 Assistant Gateway এবং Windows startup যাচাই করা হয়নি। Engineering Engine-এর direct write tool নেই। এগুলো চালু হয়েছে বলে ধরে নিও না—প্রতিটি আলাদা করে test করতে হবে।
