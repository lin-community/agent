/* agent v0.1.6 — Theme toggle, clipboard helpers, and Agent Loop & Budget Configurator */
(() => {
  const root = document.documentElement;
  const isZh = root.lang === "zh-CN" || root.dataset.defaultLang === "zh";

  // 1. Theme toggle persisted in localStorage["lin-doc-theme"]
  const themeBtn = document.getElementById("themeBtn");
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try {
        localStorage.setItem("lin-doc-theme", next);
      } catch {}
    });
  }

  // 2. Mobile navigation drawer
  const menuBtn = document.getElementById("menuBtn");
  const mainNav = document.getElementById("mainNav");
  if (menuBtn && mainNav) {
    menuBtn.addEventListener("click", () => {
      const open = menuBtn.getAttribute("aria-expanded") === "true";
      menuBtn.setAttribute("aria-expanded", String(!open));
      mainNav.classList.toggle("open", !open);
    });
    mainNav.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => {
        menuBtn.setAttribute("aria-expanded", "false");
        mainNav.classList.remove("open");
      });
    });
  }

  // 3. Clipboard helper with fallback
  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    document.body.removeChild(ta);
    return ok;
  }

  function flashButton(btn, doneLabel) {
    const labelEl = btn.querySelector("[data-copy-label]") || btn;
    const prev = labelEl.textContent;
    labelEl.textContent = doneLabel;
    btn.classList.add("copied");
    setTimeout(() => {
      labelEl.textContent = prev;
      btn.classList.remove("copied");
    }, 1500);
  }

  const copiedText = isZh ? "已复制" : "Copied";

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const txt = btn.getAttribute("data-copy") || "";
      if (await copyText(txt)) {
        flashButton(btn, copiedText);
      }
    });
  });

  document.querySelectorAll("[data-copy-target]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-copy-target");
      const el = id ? document.getElementById(id) : null;
      if (el && (await copyText(el.textContent || ""))) {
        flashButton(btn, copiedText);
      }
    });
  });

  // 4. Interactive Proof Block: Agent Tool-Use Loop & Budget Configurator
  const cfgRoot = document.getElementById("agentConfigurator");
  if (!cfgRoot) return;

  const els = {
    provider: document.getElementById("cfgProvider"),
    memory: document.getElementById("cfgMemory"),
    maxSteps: document.getElementById("cfgMaxSteps"),
    maxCalls: document.getElementById("cfgMaxCalls"),
    maxTokens: document.getElementById("cfgMaxTokens"),
    tools: document.getElementById("cfgTools"),
    guard: document.getElementById("cfgGuard"),
    stream: document.getElementById("cfgStream"),
    mcp: document.getElementById("cfgMcp"),
    output: document.getElementById("cfgCodeOut"),
    badges: document.getElementById("cfgPosture"),
    presets: Array.from(cfgRoot.querySelectorAll("[data-preset]")),
  };

  const PRESETS = {
    mock: {
      provider: "mock",
      memory: "none",
      maxSteps: 8,
      maxCalls: 12,
      maxTokens: 16384,
      tools: true,
      guard: true,
      stream: false,
      mcp: false,
    },
    openai: {
      provider: "openai",
      memory: "none",
      maxSteps: 12,
      maxCalls: 24,
      maxTokens: 32768,
      tools: true,
      guard: true,
      stream: true,
      mcp: false,
    },
    mcp: {
      provider: "anthropic",
      memory: "rag",
      maxSteps: 10,
      maxCalls: 16,
      maxTokens: 32768,
      tools: true,
      guard: true,
      stream: true,
      mcp: true,
    },
    rag: {
      provider: "gemini",
      memory: "kv",
      maxSteps: 12,
      maxCalls: 20,
      maxTokens: 65536,
      tools: true,
      guard: true,
      stream: false,
      mcp: false,
    },
  };

  function clampInt(input, min, max, fallback) {
    const n = parseInt(input.value, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function buildLinCode(s) {
    const imports = ["import agent"];
    if (s.provider === "mock" && s.tools) imports.push("import llm");
    if (s.mcp) imports.push("import mcp");

    const lines = [...imports, ""];

    // Tools
    lines.push("let tools = agent.ToolRegistry.New()");
    if (s.tools) {
      lines.push("_ = try tools.Register(agent.ToolSpec{");
      lines.push('\tname: "lookup_weather"');
      lines.push('\tdescription: "Returns weather for a city"');
      lines.push(
        '\tschemaJson: "{\\"type\\":\\"object\\",\\"properties\\":{\\"city\\":{\\"type\\":\\"string\\"}},\\"required\\":[\\"city\\"]}"'
      );
      lines.push("\triskLevel: 1");
      lines.push('}, (argsJson: String) => .Ok("Sunny 24C"))');
    }
    if (s.mcp) {
      lines.push("");
      lines.push("let bridge = agent.McpToolBridge.New(mcp.McpClient.New())");
      lines.push("let specs = try agent.McpToolBridge.ParseToolsList(rawToolsListJson)");
      lines.push(
        "_ = try bridge.RegisterSpecs(tools, specs, (name: String, argsJson: String) => {"
      );
      lines.push("\tlet req = try bridge.BuildCallToolRequest(name, argsJson)");
      lines.push("\tlet raw = try sendMcpRequest(req)");
      lines.push("\tbridge.ExtractToolResultText(raw)");
      lines.push("})");
    }

    // PolicyGuard
    lines.push("");
    lines.push("var guard = agent.PolicyGuard.New()");
    if (s.guard) {
      lines.push('try guard.AddDenyRule("no_high_risk", "riskLevel >= 3")');
      lines.push('try guard.AddPostDenyRule("no_secret_leak", "outputLen > 16384")');
    }

    // Provider
    lines.push("");
    if (s.provider === "mock") {
      lines.push("let mock = agent.MockProvider.New()");
      if (s.tools) {
        lines.push(
          'mock.PushToolCalls("thinking", [llm.ToolCall.Function("c1", "lookup_weather", "{\\"city\\":\\"Shanghai\\"}")])'
        );
      }
      if (s.stream) {
        lines.push('mock.PushStreamChunks(["It is ", "Sunny 24C ", "in Shanghai."])');
      } else {
        lines.push('mock.PushText("It is Sunny 24C in Shanghai.")');
      }
      lines.push("let provider = mock.AsProvider()");
    } else if (s.provider === "openai") {
      lines.push('let provider = agent.LlmProvider.OpenAI(apiKey, "gpt-4o-mini").AsProvider()');
    } else if (s.provider === "anthropic") {
      lines.push(
        'let provider = agent.LlmProvider.Anthropic(apiKey, "claude-3-5-sonnet-latest").AsProvider()'
      );
    } else {
      lines.push(
        'let llmProv = try agent.LlmProvider.Gemini(apiKey, "gemini-2.0-flash")'
      );
      lines.push("let provider = llmProv.AsProvider()");
    }

    // Memory
    if (s.memory === "rag") {
      lines.push("");
      lines.push("var mem = try agent.RagMemory.New(4, 5, 2048)");
      lines.push('try mem.AddDoc("doc-1", "Shanghai weather guide", [0.8f32, 0.2f32, 0.0f32, 0.0f32])');
      lines.push("let ctx = try mem.RecallContext([0.8f32, 0.2f32, 0.0f32, 0.0f32])");
    } else if (s.memory === "kv") {
      lines.push("");
      lines.push('var mem = try agent.KvBackedMemory.Open("data/agent_rag.kv", 4, 5, 2048)');
      lines.push('try mem.AddDoc("doc-1", "Shanghai weather guide", [0.8f32, 0.2f32, 0.0f32, 0.0f32])');
      lines.push("let ctx = try mem.RecallContext([0.8f32, 0.2f32, 0.0f32, 0.0f32])");
    }

    // Budgets & Loop
    lines.push("");
    lines.push("let budgets = agent.AgentBudgets{");
    lines.push(`\tmaxSteps: ${s.maxSteps}`);
    lines.push(`\tmaxToolCalls: ${s.maxCalls}`);
    lines.push(`\tmaxTotalTokens: ${s.maxTokens}`);
    lines.push("}");
    lines.push("let loop = agent.AgentLoop.New(provider, tools, guard, budgets)");

    // Execution
    const hasCtx = s.memory !== "none";
    if (s.stream) {
      const fn = hasCtx ? "RunStreaming" : "RunStream";
      const args = hasCtx
        ? '"You are concise.", "Weather in Shanghai?", ctx, (ev: agent.StreamEvent) => {'
        : '"You are concise.", "Weather in Shanghai?", (ev: agent.StreamEvent) => {';
      lines.push(`let res = try loop.${fn}(${args}`);
      lines.push("\tmatch ev {");
      lines.push("\t\t.Token(delta) => Print(delta)");
      lines.push('\t\t.ToolCalled(name, _) => Println("[tool] " + name)');
      lines.push('\t\t.Completed(steps, calls, tokens) => Println("done tokens=" + tokens.ToString())');
      lines.push("\t\t_ => ()");
      lines.push("\t}");
      lines.push("})");
    } else if (hasCtx) {
      lines.push(
        'let res = try loop.RunWithContext("You are a helpful assistant.", "Weather in Shanghai?", ctx)'
      );
    } else {
      lines.push(
        'let res = try loop.Run("You are a helpful assistant.", "Weather in Shanghai?")'
      );
    }

    return lines.join("\n");
  }

  function render() {
    const state = {
      provider: els.provider.value,
      memory: els.memory.value,
      maxSteps: clampInt(els.maxSteps, 1, 64, 12),
      maxCalls: clampInt(els.maxCalls, 0, 128, 24),
      maxTokens: clampInt(els.maxTokens, 512, 262144, 32768),
      tools: els.tools.checked,
      guard: els.guard.checked,
      stream: els.stream.checked,
      mcp: els.mcp.checked,
    };

    els.output.textContent = buildLinCode(state);

    const pills = [];
    pills.push({ cls: "", text: isZh ? "100% 纯 Lin · 0 unsafe" : "100% Pure Lin · 0 unsafe" });
    pills.push({
      cls: "cyan",
      text: `${state.maxSteps} ${isZh ? "步" : "steps"} / ${state.maxCalls} ${
        isZh ? "次工具" : "calls"
      } / ${state.maxTokens} tok`,
    });
    if (state.guard) {
      pills.push({ cls: "", text: isZh ? "Fail-Closed expr 护栏" : "Fail-Closed PolicyGuard" });
    }
    if (state.stream) {
      pills.push({ cls: "cyan", text: isZh ? "流式超预算即时中止" : "Mid-Stream Budget Abort" });
    }
    if (state.mcp) {
      pills.push({ cls: "cyan", text: "McpToolBridge" });
    }
    if (state.provider !== "mock") {
      pills.push({ cls: "gate", text: "@When(BuildTarget.HAS_NET) · TLS 1.3" });
    } else {
      pills.push({ cls: "", text: isZh ? "确定性离线 Mock" : "Offline Deterministic Mock" });
    }
    if (state.memory === "kv") {
      pills.push({ cls: "gate", text: "@When(HAS_FS && HAS_THREADS)" });
    } else if (state.memory === "rag") {
      pills.push({ cls: "", text: "RagMemory (vec_index)" });
    }

    els.badges.innerHTML = pills
      .map((p) => `<span class="posture-badge ${p.cls}">${p.text}</span>`)
      .join("");
  }

  els.presets.forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = PRESETS[btn.dataset.preset];
      if (!p) return;
      els.provider.value = p.provider;
      els.memory.value = p.memory;
      els.maxSteps.value = String(p.maxSteps);
      els.maxCalls.value = String(p.maxCalls);
      els.maxTokens.value = String(p.maxTokens);
      els.tools.checked = p.tools;
      els.guard.checked = p.guard;
      els.stream.checked = p.stream;
      els.mcp.checked = p.mcp;
      els.presets.forEach((b) => b.classList.toggle("active", b === btn));
      render();
    });
  });

  [
    els.provider,
    els.memory,
    els.maxSteps,
    els.maxCalls,
    els.maxTokens,
    els.tools,
    els.guard,
    els.stream,
    els.mcp,
  ].forEach((el) => {
    el.addEventListener("change", () => {
      els.presets.forEach((b) => b.classList.remove("active"));
      render();
    });
    el.addEventListener("input", render);
  });

  render();
})();
