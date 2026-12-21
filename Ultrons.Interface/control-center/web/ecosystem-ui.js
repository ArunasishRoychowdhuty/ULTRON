(function () {
  const escHtml = (v) => String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const state = {
    snapshot: null,
    startup: null,
    activeChatAgent: (() => {
      try {
        const saved = String(localStorage.getItem("ultron.active-chat-agent.v1") || "ULTRON").toUpperCase();
        return ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"].includes(saved) ? saved : "ULTRON";
      } catch {
        return "ULTRON";
      }
    })(),
    ecosystemMissionMode: false,
    pipelineStage: "idle",
    audioEnergy: 0,
    eventSource: null,
    reconnectTimer: null
  };

  function resolveCoreTheme() {
    const agents = state.snapshot?.agents || [];
    const runningAgent = agents.find(a => a.runtimeState === "running");
    const unavailableAny = agents.some(a => a.runtimeState === "unavailable");
    const stage = state.pipelineStage;

    if (state.startup && !state.startup.complete) {
      return { rgb: "56, 189, 248", speed: 1.5, jitter: 0.4, label: "BOOTING ECOSYSTEM" };
    }
    if (runningAgent) {
      const hex = runningAgent.color || "#22d3ee";
      const map = {
        ULTRON: "255, 77, 90",
        JARVIS: "56, 189, 248",
        MAYA: "34, 211, 238",
        PRERONA: "244, 114, 182",
        FRIDAY: "167, 139, 250"
      };
      return { rgb: map[runningAgent.id] || "56, 189, 248", speed: 2.2, jitter: 0.9, hex, label: `${runningAgent.id} RUNNING` };
    }
    if (stage === "listening") return { rgb: "34, 211, 238", speed: 1.7 + state.audioEnergy * 2, jitter: 0.5 + state.audioEnergy * 2.5 };
    if (stage === "thinking" || stage === "tools") return { rgb: "167, 139, 250", speed: 2.0, jitter: 0.85 };
    if (stage === "speaking") return { rgb: "244, 114, 182", speed: 1.9, jitter: 1.1 };
    if (stage === "error") return { rgb: "248, 113, 113", speed: 0.7, jitter: 0.25 };
    if (unavailableAny) return { rgb: "251, 191, 36", speed: 0.95, jitter: 0.2 };
    if (state.activeChatAgent === "PRERONA") return { rgb: "244, 114, 182", speed: 1.05, jitter: 0.22 };
    return { rgb: "56, 189, 248", speed: 1.0, jitter: 0.18 };
  }

  function initNeuralCanvas() {
    const canvas = document.getElementById("neural-core-canvas");
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext("2d");
    const width = canvas.width;
    const height = canvas.height;
    const cx = width / 2;
    const cy = height / 2;
    const particles = Array.from({ length: 84 }, (_, idx) => {
      const ring = idx % 3;
      return {
        angle: (idx / 84) * Math.PI * 2,
        radius: 82 + ring * 28 + (idx % 5) * 4,
        speed: (ring % 2 === 0 ? 1 : -1) * (0.004 + (idx % 7) * 0.0012),
        size: 1.1 + (idx % 3) * 0.65,
        phase: idx * 0.41
      };
    });

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    let tick = 0;

    function frame() {
      tick += 0.016;
      const theme = resolveCoreTheme();
      ctx.clearRect(0, 0, width, height);

      // Subtle orbital rings matching video aesthetic cleanly bound to state color
      for (let r = 0; r < 3; r++) {
        const rad = 84 + r * 30 + Math.sin(tick * theme.speed + r) * (theme.jitter * 3);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${theme.rgb}, ${0.14 - r * 0.03})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      const coords = [];
      for (const p of particles) {
        p.angle += p.speed * theme.speed;
        const wobble = Math.sin(tick * 2.5 + p.phase) * theme.jitter * 8;
        const r = p.radius + wobble;
        const x = cx + Math.cos(p.angle) * r;
        const y = cy + Math.sin(p.angle) * r;
        coords.push([x, y, p.size]);

        ctx.beginPath();
        ctx.arc(x, y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${theme.rgb}, 0.72)`;
        ctx.fill();
      }

      // Connect nearby orbital particles into clean neural lattice lines
      ctx.lineWidth = 0.65;
      for (let i = 0; i < coords.length; i++) {
        const next = coords[(i + 1) % coords.length];
        const hop = coords[(i + 9) % coords.length];
        const [x1, y1] = coords[i];
        const [x2, y2] = next;
        const [x3, y3] = hop;
        const d1 = Math.hypot(x2 - x1, y2 - y1);
        if (d1 < 54) {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = `rgba(${theme.rgb}, 0.22)`;
          ctx.stroke();
        }
        const d2 = Math.hypot(x3 - x1, y3 - y1);
        if (d2 < 68) {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x3, y3);
          ctx.strokeStyle = `rgba(${theme.rgb}, 0.12)`;
          ctx.stroke();
        }
      }

      if (!reduceMotion) requestAnimationFrame(frame);
    }

    frame();
  }

  function stateBadgeClass(agent) {
    if (!agent) return "stopped";
    if (agent.runtimeState === "running") return "running";
    if (agent.healthStatus === "unavailable" || agent.runtimeState === "unavailable") return "unavailable";
    if (agent.healthStatus === "degraded" || agent.runtimeState === "degraded") return "degraded";
    if (agent.runtimeState === "ready") return "ready";
    return "stopped";
  }

  function renderAgentsSurface() {
    const agents = state.snapshot?.agents || [];
    const dock = document.getElementById("ecosystem-agent-dock");
    if (dock) {
      dock.innerHTML = agents.map(a => {
        const cls = stateBadgeClass(a);
        const isSelected = a.id === state.activeChatAgent;
        const sub = a.activeTask
          ? escHtml(a.activeTask.title || "Running")
          : a.healthStatus === "unavailable"
            ? "UNAVAILABLE"
            : a.runtimeState.toUpperCase();
        return `<button type="button" class="eco-agent-pill ${cls}${isSelected ? " selected" : ""}" data-eco-agent="${escHtml(a.id)}" style="--agent-accent:${escHtml(a.color || "#38bdf8")}">
          <span class="eco-dot"></span>
          <span class="eco-pill-copy"><strong>${escHtml(a.displayName)}</strong><small>${sub} · ${Number(a.skillCount || 0)} skills · ${Number(a.memoryCount || 0)} mem</small></span>
        </button>`;
      }).join("");

      dock.querySelectorAll("[data-eco-agent]").forEach(btn => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ecoAgent;
          const agent = (state.snapshot?.agents || []).find(a => a.id === id);
          setActiveChatAgent(id);
          inspectAgentSummary(agent);
        });
      });
    }

    const overviewGrid = document.getElementById("overview-ecosystem-grid");
    if (overviewGrid) {
      overviewGrid.innerHTML = agents.map(a => {
        const cls = stateBadgeClass(a);
        const detailText = a.activeTask
          ? `Running: ${a.activeTask.title}`
          : (a.lastError ? a.lastError : a.title);
        return `<article class="eco-card ${cls}" style="--agent-accent:${escHtml(a.color || "#38bdf8")}">
          <div class="eco-card-top">
            <div class="eco-card-title"><span class="eco-dot"></span><strong>${escHtml(a.displayName)}</strong></div>
            <span class="eco-status-badge ${cls}">${escHtml((a.healthStatus === "unavailable" ? "UNAVAILABLE" : a.runtimeState).toUpperCase())}</span>
          </div>
          <p class="eco-card-role">${escHtml(a.personality || detailText)}</p>
          <div class="eco-card-meta">
            <span>${escHtml(a.memoryScope)} (${Number(a.memoryCount || 0)}) · ${Number(a.skillCount || 0)} skills · ${Number(a.conversation?.messageCount || 0)} chats</span>
            <span>Q:${Number(a.queueDepth || 0)}</span>
          </div>
        </article>`;
      }).join("");

      overviewGrid.querySelectorAll(".eco-card").forEach((card, i) => {
        const agent = agents[i];
        if (!agent) return;
        card.style.cursor = "pointer";
        card.addEventListener("click", () => {
          setActiveChatAgent(agent.id);
          document.querySelector('[data-page="chat"]')?.click();
        });
      });
    }
  }

  function renderStartupAndCalibration() {
    const cal = state.snapshot?.calibration;
    const calEl = document.getElementById("ecosystem-calibration");
    const calScoreEl = document.getElementById("eco-calibration-score");
    if (calScoreEl && cal) {
      calScoreEl.textContent = `${cal.score}/${cal.total}`;
    }
    if (calEl && cal) {
      calEl.innerHTML = (cal.items || []).map(item => `
        <div class="eco-cal-row ${item.ok ? "ok" : "warn"}">
          <span class="eco-cal-mark">${item.ok ? "✓" : "!"}</span>
          <div class="eco-cal-copy"><strong>${escHtml(item.label)}</strong><small>${escHtml(item.detail || item.status)}</small></div>
        </div>
      `).join("");
    }

    const boot = state.startup;
    const barEl = document.getElementById("ecosystem-startup-bar");
    if (barEl && boot) {
      const stages = boot.stages || [];
      const doneCount = stages.filter(s => s.status === "completed" || s.status === "degraded").length;
      const failCount = stages.filter(s => s.status === "failed").length;
      const current = stages.find(s => s.status === "running") || stages[stages.length - 1];
      const pct = stages.length ? Math.round((doneCount / stages.length) * 100) : 0;
      const statusLabel = boot.complete
        ? (failCount ? `Boot ${doneCount}/${stages.length} (${failCount} failed)` : `Ecosystem Online · ${doneCount}/${stages.length} Stages`)
        : `Initializing · ${current?.label || ""} (${doneCount}/${stages.length})`;
      barEl.innerHTML = `
        <div class="eco-boot-top"><span>${escHtml(statusLabel)}</span><span>${pct}%</span></div>
        <div class="eco-boot-track"><i style="width:${pct}%"></i></div>
      `;
    }
  }

  function renderCommsAndMission() {
    const commsEl = document.getElementById("ecosystem-comms-feed");
    const msgs = state.snapshot?.recentMessages || [];
    if (commsEl) {
      commsEl.innerHTML = msgs.length
        ? msgs.slice(0, 10).map(m => {
            const ts = m.created_at ? new Date(m.created_at).toLocaleTimeString() : "";
            const note = m.payload?.summary || m.payload?.userRequest || m.payload?.error || m.status || "";
            return `<div class="eco-msg-row">
              <span class="eco-msg-route">${escHtml(m.source_agent)} → ${escHtml(m.target_agent)}</span>
              <span class="eco-msg-event">${escHtml(m.event)}</span>
              <span class="eco-msg-detail">${escHtml(String(note).slice(0, 90))}</span>
              <time>${escHtml(ts)}</time>
            </div>`;
          }).join("")
        : '<div class="empty-state">No inter-agent handoffs yet.</div>';
    }
  }

  function renderMissionDag(mission) {
    const dagEl = document.getElementById("ecosystem-mission-dag");
    if (!dagEl || !mission) return;
    const nodes = mission.dagNodes || [];
    dagEl.innerHTML = `
      <div class="eco-dag-head"><strong>${escHtml(mission.id)}</strong><span class="eco-status-badge ${mission.status === "completed" ? "ready" : mission.status === "failed" ? "unavailable" : "running"}">${escHtml((mission.status || "").toUpperCase())}</span></div>
      <div class="eco-dag-nodes">${nodes.map(n => `
        <div class="eco-dag-node ${escHtml(n.status || "pending")}">
          <strong>${escHtml(n.title || n.nodeId)}</strong>
          <small>${escHtml((n.role || "").toUpperCase())} · ${escHtml((n.status || "pending").toUpperCase())}</small>
        </div>
      `).join("")}</div>
    `;
  }

  function applySnapshot(data) {
    if (!data || typeof data !== "object") return;
    state.snapshot = data;
    if (data.startup) state.startup = data.startup;
    renderAgentsSurface();
    renderStartupAndCalibration();
    renderCommsAndMission();
  }

  function inspectAgentSummary(agent) {
    if (!agent) return;
    const detail = document.getElementById("voice-pipeline-detail");
    if (detail) {
      detail.textContent = `${agent.displayName} (${agent.title}): ${agent.healthStatus.toUpperCase()} · ${agent.memoryScope} (${agent.memoryCount} memories) · ${agent.toolRegistryCount} tools`;
    }
  }

  async function recoverEcosystemAgent(agentId) {
    try {
      await fetch(`/api/ecosystem/agents/${encodeURIComponent(agentId)}/recover`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      await fetchSnapshot();
    } catch {}
  }

  const VALID_AGENTS = ["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"];
  let activeDashboard = null;

  async function loadAgentDashboard(agentId) {
    const id = VALID_AGENTS.includes(agentId) ? agentId : "ULTRON";
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(id)}/dashboard`, { cache: "no-store" });
      if (!res.ok) return;
      const dash = await res.json();
      if (state.activeChatAgent !== id) return;
      activeDashboard = dash;
      renderAgentWorkspace(dash);
    } catch {}
  }

  function renderAgentWorkspace(dash) {
    if (!dash || !dash.identity) return;
    const card = document.getElementById("agent-workspace-card");
    const ident = dash.identity;
    if (card) card.style.setProperty("--ws-accent", ident.accentColor || "#38bdf8");
    const taglineEl = document.getElementById("agent-ws-tagline");
    const titleEl = document.getElementById("agent-ws-title");
    const styleEl = document.getElementById("agent-ws-style");
    const scopeEl = document.getElementById("agent-ws-scope");
    if (taglineEl) taglineEl.textContent = (ident.tagline || ident.personality || "").toUpperCase();
    if (titleEl) titleEl.textContent = `${ident.displayName} — ${ident.title}`;
    if (styleEl) styleEl.textContent = ident.communicationStyle || "";
    if (scopeEl) scopeEl.textContent = ident.memoryScope || `agent_${ident.id.toLowerCase()}`;

    const metaEl = document.getElementById("agent-ws-meta");
    if (metaEl) {
      const memCount = Number(dash.memory?.count || 0);
      const skillCount = Array.isArray(dash.skills) ? dash.skills.length : 0;
      const msgCount = Number(dash.conversationSummary?.messageCount || 0);
      const risk = dash.permissions?.maxRiskLevel || "L1";
      metaEl.innerHTML = `
        <div class="eco-ws-stat"><small>MEMORY NAMESPACE</small><strong>${escHtml(ident.memoryScope)} (${memCount})</strong></div>
        <div class="eco-ws-stat"><small>ISOLATED CHATS</small><strong>${msgCount} messages</strong></div>
        <div class="eco-ws-stat"><small>SKILLS &amp; TOOLS</small><strong>${skillCount} skills · ${Number(dash.permissions?.toolCount || 0)} tools (${escHtml(risk)})</strong></div>
        <div class="eco-ws-stat"><small>BRAIN ENGINE</small><strong>Shared Single Brain</strong></div>
      `;
    }

    const compEl = document.getElementById("agent-ws-companion");
    if (compEl) {
      if (dash.companion) {
        const topics = (dash.companion.activeTopics || []).join(" · ") || "Ready for open bilingual chat";
        compEl.hidden = false;
        compEl.innerHTML = `<strong>PRERONA Companion &amp; Motivation Engine (${escHtml((dash.companion.mood || "warm").toUpperCase())}):</strong> ${escHtml(dash.companion.motivationAdvice || "")} <br><small>Continuity: ${escHtml(topics)}</small>`;
      } else {
        compEl.hidden = true;
        compEl.innerHTML = "";
      }
    }

    const promptsEl = document.getElementById("agent-ws-prompts");
    if (promptsEl) {
      const list = Array.isArray(ident.suggestedPrompts) ? ident.suggestedPrompts : [];
      promptsEl.innerHTML = list.map(p => `<button type="button" class="eco-ws-prompt-btn" data-prompt-text="${escHtml(p)}">${escHtml(p)}</button>`).join("");
      promptsEl.querySelectorAll("[data-prompt-text]").forEach(btn => {
        btn.addEventListener("click", () => {
          const inputEl = document.getElementById("chat-input");
          if (inputEl) {
            inputEl.value = btn.dataset.promptText || "";
            inputEl.focus();
          }
        });
      });
    }

    const threadEl = document.getElementById("agent-thread-messages");
    if (threadEl) {
      const msgs = Array.isArray(dash.conversationHistory) ? dash.conversationHistory : [];
      if (!msgs.length) {
        const greet = ident.greetings?.en || `${ident.displayName} workspace ready.`;
        threadEl.innerHTML = `<div class="eco-ws-msg assistant"><div class="eco-ws-msg-head"><span>${escHtml(ident.displayName)}</span><span>ISOLATED THREAD READY</span></div>${escHtml(greet)}</div>`;
      } else {
        threadEl.innerHTML = msgs.slice(-20).map(m => {
          const ts = m.createdAt ? new Date(m.createdAt).toLocaleTimeString() : "";
          const label = m.role === "user" ? "YOU" : ident.displayName;
          return `<div class="eco-ws-msg ${m.role === "user" ? "user" : "assistant"}"><div class="eco-ws-msg-head"><span>${escHtml(label)}</span><span>${escHtml(ts)}</span></div>${escHtml(m.content || "")}</div>`;
        }).join("");
        threadEl.scrollTop = threadEl.scrollHeight;
      }
    }
  }

  function setActiveChatAgent(agentId) {
    const up = String(agentId || "ULTRON").toUpperCase();
    const target = VALID_AGENTS.includes(up) ? up : "ULTRON";
    if (state.activeChatAgent !== target && window.ultronApp?.isBusy?.()) {
      window.ultronApp?.notify?.("বর্তমান উত্তর শেষ হলে অন্য Agent নির্বাচন করো।");
      return;
    }
    state.activeChatAgent = target;
    try { localStorage.setItem("ultron.active-chat-agent.v1", target); } catch {}
    const nameEl = document.querySelector("#page-chat .console-name");
    const subEl = document.getElementById("voice-orb-sub");
    const inputEl = document.getElementById("chat-input");
    const profileSel = document.getElementById("voice-profile");
    const pillBtn = document.getElementById("eco-persona-toggle");

    const agent = (state.snapshot?.agents || []).find(a => a.id === target);
    const tagline = agent?.identity?.tagline || agent?.personality || target;
    if (nameEl) nameEl.textContent = target;
    if (subEl) subEl.textContent = tagline.toUpperCase();
    if (inputEl) {
      inputEl.placeholder = target === "PRERONA"
        ? "Chat naturally with PRERONA in Bengali or English (Enter to send)"
        : `Message ${target} directly in its dedicated chat thread (Enter to send)`;
    }
    if (profileSel) {
      const voiceMap = {
        ULTRON: "ultron-deep",
        JARVIS: "jarvis-crisp",
        MAYA: "maya-curious",
        FRIDAY: "friday-tech",
        PRERONA: "prerona-warm"
      };
      const nextVoice = voiceMap[target] || "ultron-deep";
      if ([...profileSel.options].some(o => o.value === nextVoice)) {
        profileSel.value = nextVoice;
        profileSel.dispatchEvent(new Event("change"));
      }
    }
    if (pillBtn) {
      pillBtn.textContent = `AGENT: ${target}`;
    }
    renderAgentsSurface();
    void window.ultronApp?.switchConversationAgent?.(target);
    void loadAgentDashboard(target);
  }

  async function fetchSnapshot() {
    try {
      const res = await fetch("/api/ecosystem/status", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      applySnapshot(data);
    } catch {}
  }

  function connectStream() {
    if (state.eventSource) return;
    try {
      const es = new EventSource("/api/ecosystem/stream");
      state.eventSource = es;

      es.addEventListener("snapshot", (ev) => {
        try { applySnapshot(JSON.parse(ev.data)); } catch {}
      });

      es.addEventListener("ecosystem", (ev) => {
        try {
          const envelope = JSON.parse(ev.data);
          if (envelope.type === "STARTUP_STAGE" && envelope.detail?.stage) {
            if (!state.startup) state.startup = { complete: false, stages: [] };
            const s = envelope.detail.stage;
            const list = state.startup.stages || [];
            const idx = list.findIndex(x => x.id === s.id);
            if (idx >= 0) list[idx] = s;
            else list.push(s);
            state.startup.stages = list;
            renderStartupAndCalibration();
          } else {
            void fetchSnapshot();
          }
        } catch {}
      });

      es.addEventListener("agent_message", (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (!state.snapshot) state.snapshot = { recentMessages: [] };
          const list = Array.isArray(state.snapshot.recentMessages) ? state.snapshot.recentMessages : [];
          if (!list.some(m => m.id === msg.id)) {
            state.snapshot.recentMessages = [msg, ...list].slice(0, 35);
            renderCommsAndMission();
          }
        } catch {}
      });

      es.onerror = () => {
        es.close();
        state.eventSource = null;
        if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(connectStream, 4000);
      };
    } catch {}
  }

  function bindControls() {
    const toggleBtn = document.getElementById("eco-persona-toggle");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        const idx = VALID_AGENTS.indexOf(state.activeChatAgent);
        const next = VALID_AGENTS[(idx + 1) % VALID_AGENTS.length];
        setActiveChatAgent(next);
      });
    }

    const clearAgentBtn = document.getElementById("agent-ws-clear-btn");
    if (clearAgentBtn) {
      clearAgentBtn.addEventListener("click", async () => {
        const id = state.activeChatAgent || "ULTRON";
        await fetch(`/api/agents/${encodeURIComponent(id)}/chat/history`, { method: "DELETE" }).catch(() => {});
        await window.ultronApp?.switchConversationAgent?.(id);
        await loadAgentDashboard(id);
      });
    }

    const missionModeBtn = document.getElementById("eco-mission-mode-btn");
    if (missionModeBtn) {
      missionModeBtn.addEventListener("click", () => {
        state.ecosystemMissionMode = !state.ecosystemMissionMode;
        missionModeBtn.classList.toggle("active", state.ecosystemMissionMode);
        missionModeBtn.textContent = state.ecosystemMissionMode ? "5-AGENT MISSION: ON" : "5-AGENT MISSION: AUTO";
      });
    }

    const recalBtn = document.getElementById("eco-recalibrate-btn");
    if (recalBtn) {
      recalBtn.addEventListener("click", async () => {
        recalBtn.disabled = true;
        recalBtn.textContent = "Recalibrating…";
        try {
          const res = await fetch("/api/ecosystem/startup", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ probeNative: false, probeProviders: false })
          });
          if (res.ok) {
            const data = await res.json();
            if (data.ecosystem) applySnapshot({ ...data.ecosystem, startup: data.startup });
          }
        } catch {} finally {
          recalBtn.disabled = false;
          recalBtn.textContent = "Recalibrate";
        }
      });
    }

    const runMissionBtn = document.getElementById("eco-run-mission-btn");
    if (runMissionBtn) {
      runMissionBtn.addEventListener("click", async () => {
        const inputEl = document.getElementById("chat-input");
        const instruction = (inputEl?.value || "").trim() || "Run ecosystem diagnostics across workspace and Ubuntu host";
        runMissionBtn.disabled = true;
        runMissionBtn.textContent = "Running DAG…";
        try {
          const res = await fetch("/api/ecosystem/mission", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ instruction })
          });
          if (res.ok) {
            const data = await res.json();
            if (data.mission) renderMissionDag(data.mission);
            await fetchSnapshot();
          }
        } catch {} finally {
          runMissionBtn.disabled = false;
          runMissionBtn.textContent = "Run Ecosystem DAG";
        }
      });
    }
  }

  window.ultronEcosystem = {
    getActiveChatAgent: () => state.activeChatAgent,
    setActiveChatAgent,
    refreshActiveAgentDashboard: () => loadAgentDashboard(state.activeChatAgent),
    isEcosystemMissionEnabled: () => state.ecosystemMissionMode,
    setPipelineState: (stage, bands) => {
      state.pipelineStage = String(stage || "idle");
      if (Array.isArray(bands) && bands.length) {
        const avg = bands.reduce((s, b) => s + Number(b || 0), 0) / bands.length;
        state.audioEnergy = Math.min(1, avg);
      }
    },
    refresh: () => Promise.all([fetchSnapshot(), loadAgentDashboard(state.activeChatAgent)])
  };

  document.addEventListener("DOMContentLoaded", () => {
    initNeuralCanvas();
    bindControls();
    void fetchSnapshot();
    void window.ultronApp?.switchConversationAgent?.(state.activeChatAgent);
    void loadAgentDashboard(state.activeChatAgent);
    connectStream();
  });
})();
