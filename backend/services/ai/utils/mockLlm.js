// A scripted stand-in for the LLM, for local development without an API key
// (LLM_PROVIDER=mock). It exercises the real graph, tools, file service and
// SSE events: it reads the tree, writes a small demo page, then replies.
// It is never available in production (see llm.js).
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";

let callCounter = 0;
const callId = () => `mock_call_${Date.now()}_${++callCounter}`;

const DEMO_FILES = {
  "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CodeNexus demo</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="card">
    <h1>Hello from CodeNexus</h1>
    <p id="clock"></p>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
  "style.css": `body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  font-family: system-ui, sans-serif;
  background: #0f172a;
  color: #e2e8f0;
}
.card {
  padding: 2rem 3rem;
  border-radius: 1rem;
  background: #1e293b;
  text-align: center;
}
#clock {
  font-size: 2rem;
  font-variant-numeric: tabular-nums;
}
`,
  "script.js": `const clock = document.getElementById("clock");
function tick() {
  clock.textContent = new Date().toLocaleTimeString();
}
tick();
setInterval(tick, 1000);
`,
};

function parse(content) {
  try {
    return JSON.parse(typeof content === "string" ? content : JSON.stringify(content));
  } catch {
    return null;
  }
}

class MockToolModel {
  async invoke(messages) {
    // Only look at what happened since the latest user message.
    let start = 0;
    messages.forEach((m, i) => {
      if (HumanMessage.isInstance(m)) start = i;
    });
    const toolResults = messages.slice(start).filter((m) => ToolMessage.isInstance(m));

    if (toolResults.length === 0) {
      return new AIMessage({
        content: "",
        tool_calls: [{ id: callId(), name: "get_tree", args: {}, type: "tool_call" }],
      });
    }

    if (toolResults.length === 1) {
      const tree = parse(toolResults[0].content)?.tree ?? [];
      const root = tree[0];
      if (!root) return new AIMessage("I couldn't find this project's root folder.");
      const existing = new Map((root.children ?? []).map((c) => [c.name, c]));
      const tool_calls = Object.entries(DEMO_FILES).map(([name, content]) =>
        existing.has(name)
          ? { id: callId(), name: "update_file", args: { fileId: existing.get(name).id, name, content }, type: "tool_call" }
          : { id: callId(), name: "create_file", args: { name, parentId: root.id, content }, type: "tool_call" }
      );
      return new AIMessage({ content: "", tool_calls });
    }

    return new AIMessage(
      "Done (mock model): I wrote `index.html`, `style.css` and `script.js`, a small page with a live clock. " +
        "Open the Preview to see it. Set LLM_PROVIDER=omniroute,groq and the OMNIROUTE_* / GROQ_* keys to use the real AI."
    );
  }
}

export function createMockModel() {
  return { bindTools: () => new MockToolModel() };
}
