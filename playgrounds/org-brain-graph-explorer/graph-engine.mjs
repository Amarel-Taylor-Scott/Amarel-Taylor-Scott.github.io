export const STARTER_BLUEPRINTS = {
  "multi-agent-agency-ops": {
    title: "Multi-Agent Agency Ops Org Brain",
    tagline: "Connect client briefs, brand voices, campaign research, and delivery handoffs across every AI chat.",
    nodes: [
      { id: "N-CLIENT-BRIEF", type: "brief", title: "Client Kickoff & Goals", summary: "Target audience, core offer, brand tone, and key deliverables per client workspace." },
      { id: "N-BRAND-VOICE", type: "guide", title: "Brand Voice & Style Rules", summary: "Vocabulary, formatting guidelines, tone constraints, and reference examples." },
      { id: "N-CAMPAIGN-MAP", type: "workflow", title: "Campaign Execution Graph", summary: "Links creative assets, landing pages, hooks, and weekly delivery milestones." },
      { id: "N-RESEARCH-NOTES", type: "research", title: "Competitor & Audience Notes", summary: "Semantic memory of customer pain points, winning angles, and experiments." },
      { id: "N-HANDOFF-LOG", type: "handoff", title: "Cross-Agent Session Handoffs", summary: "Structured daily state so Grok Bot, Cursor, and Claude resume with zero recap." },
      { id: "N-DELIVERY-SOP", type: "sop", title: "QA & Delivery Checklist", summary: "Step-by-step packaging and launch checklist before client handoff." }
    ],
    edges: [
      { source: "N-CLIENT-BRIEF", relation: "governs", target: "N-CAMPAIGN-MAP" },
      { source: "N-BRAND-VOICE", relation: "shapes", target: "N-CAMPAIGN-MAP" },
      { source: "N-RESEARCH-NOTES", relation: "informs", target: "N-CLIENT-BRIEF" },
      { source: "N-CAMPAIGN-MAP", relation: "logs_to", target: "N-HANDOFF-LOG" },
      { source: "N-HANDOFF-LOG", relation: "feeds", target: "N-DELIVERY-SOP" },
      { source: "N-BRAND-VOICE", relation: "referenced_by", target: "N-DELIVERY-SOP" }
    ]
  },
  "creator-studio-hub": {
    title: "Creator & Media Studio Org Brain",
    tagline: "Unify scripts, hook libraries, reusable media catalogs, publishing calendars, and sponsor kits.",
    nodes: [
      { id: "N-HOOK-VAULT", type: "library", title: "High-Retention Hook Bank", summary: "Tested opening lines, curiosity gaps, and visual intros grouped by topic." },
      { id: "N-SCRIPT-BLUEPRINT", type: "template", title: "Episode & Short Script Structure", summary: "Reusable pacing beats, visual cues, and call-to-action templates." },
      { id: "N-MEDIA-CATALOG", type: "inventory", title: "Reusable B-Roll & Audio Index", summary: "Tagged clips, tracks, thumbnails, and graphic templates searchable by theme." },
      { id: "N-CHANNEL-CAL", type: "schedule", title: "Cross-Channel Publishing Cadence", summary: "Tracks videos, shorts, articles, and community updates across channels." },
      { id: "N-AUDIENCE-SIGNALS", type: "telemetry", title: "Audience Questions & Comments", summary: "Recurring viewer questions and high-performing themes seeding next scripts." },
      { id: "N-SPONSOR-KIT", type: "partner", title: "Sponsor Packages & Placement History", summary: "Slot descriptions, audience stats, and campaign recaps." }
    ],
    edges: [
      { source: "N-AUDIENCE-SIGNALS", relation: "sparks", target: "N-HOOK-VAULT" },
      { source: "N-HOOK-VAULT", relation: "opens", target: "N-SCRIPT-BLUEPRINT" },
      { source: "N-MEDIA-CATALOG", relation: "supplies", target: "N-SCRIPT-BLUEPRINT" },
      { source: "N-SCRIPT-BLUEPRINT", relation: "scheduled_in", target: "N-CHANNEL-CAL" },
      { source: "N-SPONSOR-KIT", relation: "placed_in", target: "N-CHANNEL-CAL" },
      { source: "N-CHANNEL-CAL", relation: "measures_into", target: "N-AUDIENCE-SIGNALS" }
    ]
  },
  "solo-saas-builder": {
    title: "Solo SaaS Builder Org Brain",
    tagline: "Keep architecture maps, engineering decisions, user feedback, runbooks, and launch checklists connected.",
    nodes: [
      { id: "N-ARCH-MAP", type: "architecture", title: "System Architecture & Endpoints", summary: "Live services, databases, edge workers, routes, and dependency graph." },
      { id: "N-DECISION-LOG", type: "adr", title: "Engineering & Product Decisions", summary: "Why each stack choice was made, trade-offs, and rejected alternatives." },
      { id: "N-USER-FEEDBACK", type: "insight", title: "User Friction & Feature Requests", summary: "Clustered feedback from onboarding, GitHub issues, and community chats." },
      { id: "N-LAUNCH-PLAYBOOK", type: "growth", title: "Distribution & Directory Checklist", summary: "Product launch assets, changelogs, demo URLs, and community channels." },
      { id: "N-RUNBOOK", type: "ops", title: "Deploy & Incident Runbooks", summary: "Build commands, smoke tests, rollback steps, and health endpoints." },
      { id: "N-ROADMAP", type: "plan", title: "Weekly Priority Queue", summary: "Top shipping targets tied directly to user feedback and architecture notes." }
    ],
    edges: [
      { source: "N-USER-FEEDBACK", relation: "prioritizes", target: "N-ROADMAP" },
      { source: "N-ARCH-MAP", relation: "constrains", target: "N-ROADMAP" },
      { source: "N-ROADMAP", relation: "records", target: "N-DECISION-LOG" },
      { source: "N-ARCH-MAP", relation: "operated_by", target: "N-RUNBOOK" },
      { source: "N-ROADMAP", relation: "announced_via", target: "N-LAUNCH-PLAYBOOK" },
      { source: "N-DECISION-LOG", relation: "explains", target: "N-ARCH-MAP" }
    ]
  },
  "catalog-commerce-ops": {
    title: "Catalog & Storefront Ops Org Brain",
    tagline: "Connect product specs, supplier lead times, FAQ memory, copy angles, and seasonal drops.",
    nodes: [
      { id: "N-PRODUCT-CATALOG", type: "catalog", title: "Product Specs & Positioning", summary: "Core benefits, use cases, compatibility notes, and bundle pairings." },
      { id: "N-SUPPLIER-NOTES", type: "vendor", title: "Supplier Lead Times & Contacts", summary: "Restock windows, fulfillment constraints, and backup sourcing notes." },
      { id: "N-CUSTOMER-FAQ", type: "support", title: "Support FAQ & Objection Memory", summary: "Buyer questions, troubleshooting steps, and shipping answers." },
      { id: "N-PROMO-CALENDAR", type: "campaign", title: "Seasonal & Bundle Campaigns", summary: "Upcoming drops, landing page angles, and channel themes." },
      { id: "N-COPY-ANGLES", type: "creative", title: "Product Copy & Comparison Angles", summary: "Tested headlines, before/after framings, and comparison tables." },
      { id: "N-OPS-HANDOFF", type: "handoff", title: "Daily Fulfillment & Store Notes", summary: "Active stock alerts, campaign status, and priority store updates." }
    ],
    edges: [
      { source: "N-PRODUCT-CATALOG", relation: "sourced_from", target: "N-SUPPLIER-NOTES" },
      { source: "N-CUSTOMER-FAQ", relation: "refines", target: "N-COPY-ANGLES" },
      { source: "N-PRODUCT-CATALOG", relation: "featured_in", target: "N-PROMO-CALENDAR" },
      { source: "N-COPY-ANGLES", relation: "powers", target: "N-PROMO-CALENDAR" },
      { source: "N-SUPPLIER-NOTES", relation: "alerts", target: "N-OPS-HANDOFF" },
      { source: "N-PROMO-CALENDAR", relation: "tracked_in", target: "N-OPS-HANDOFF" }
    ]
  },
  "field-service-desk": {
    title: "Service Desk & Operations Org Brain",
    tagline: "Organize client intake checklists, scheduling workflows, crew handoffs, equipment guides, and site history.",
    nodes: [
      { id: "N-INTAKE-GUIDE", type: "intake", title: "Client Intake & Scoping Checklist", summary: "Questions to capture site details, urgency, and required equipment." },
      { id: "N-DISPATCH-FLOW", type: "workflow", title: "Scheduling & Route Coordination", summary: "Service zones, crew assignments, and buffer windows between jobs." },
      { id: "N-EQUIP-GUIDE", type: "reference", title: "Equipment & Parts Reference", summary: "Standard kits, compatible parts, and maintenance schedules." },
      { id: "N-SITE-HISTORY", type: "history", title: "Recurring Client & Site Notes", summary: "Access instructions, prior work completed, and site-specific notes." },
      { id: "N-CREW-HANDOFF", type: "handoff", title: "End-of-Day Crew Handoff Log", summary: "Completed jobs, open follow-ups, and next-morning prep items." },
      { id: "N-FOLLOWUP-SEQ", type: "comms", title: "Post-Job Follow-Up & Care Notes", summary: "Check-in templates, care reminders, and seasonal tune-up prompts." }
    ],
    edges: [
      { source: "N-INTAKE-GUIDE", relation: "creates", target: "N-DISPATCH-FLOW" },
      { source: "N-SITE-HISTORY", relation: "informs", target: "N-DISPATCH-FLOW" },
      { source: "N-EQUIP-GUIDE", relation: "equips", target: "N-DISPATCH-FLOW" },
      { source: "N-DISPATCH-FLOW", relation: "closes_into", target: "N-CREW-HANDOFF" },
      { source: "N-CREW-HANDOFF", relation: "updates", target: "N-SITE-HISTORY" },
      { source: "N-CREW-HANDOFF", relation: "triggers", target: "N-FOLLOWUP-SEQ" }
    ]
  }
};

export function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

export function searchAndTraverse(blueprint, query, maxHops = 2) {
  const nodes = Array.isArray(blueprint?.nodes) ? blueprint.nodes : [];
  const edges = Array.isArray(blueprint?.edges) ? blueprint.edges : [];
  const qTokens = new Set(tokenize(query));
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

  const scored = nodes.map((n) => {
    const docTokens = tokenize(`${n.id} ${n.type} ${n.title} ${n.summary}`);
    if (qTokens.size === 0 || docTokens.length === 0) {
      return { node: n, score: 0.25 };
    }
    const freq = new Map();
    for (const t of docTokens) freq.set(t, (freq.get(t) || 0) + 1);
    let overlap = 0;
    for (const qt of qTokens) {
      for (const [dt, cnt] of freq.entries()) {
        if (dt === qt) overlap += cnt;
        else if (dt.startsWith(qt) || qt.startsWith(dt)) overlap += 0.5;
      }
    }
    const score = Number(Math.min(1, overlap / Math.sqrt(qTokens.size * docTokens.length + 1)).toFixed(4));
    return { node: n, score };
  });

  scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  const seeds = scored.filter((s) => s.score > 0).slice(0, 3);
  const effectiveSeeds = seeds.length > 0 ? seeds : scored.slice(0, 2);

  // Build undirected adjacency for multi-hop expansion
  const adj = new Map();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (adj.has(e.source)) adj.get(e.source).push({ next: e.target, edge: e });
    if (adj.has(e.target)) adj.get(e.target).push({ next: e.source, edge: e });
  }

  const hopMap = new Map();
  const queue = [];
  for (const s of effectiveSeeds) {
    hopMap.set(s.node.id, 0);
    queue.push({ id: s.node.id, hop: 0 });
  }
  const traversedEdges = [];
  const seenEdge = new Set();

  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur.hop >= maxHops) continue;
    for (const step of adj.get(cur.id) || []) {
      const ek = `${step.edge.source}|${step.edge.relation}|${step.edge.target}`;
      if (!seenEdge.has(ek)) {
        seenEdge.add(ek);
        traversedEdges.push(step.edge);
      }
      if (!hopMap.has(step.next) && byId[step.next]) {
        hopMap.set(step.next, cur.hop + 1);
        queue.push({ id: step.next, hop: cur.hop + 1 });
      }
    }
  }

  return {
    query: String(query || ""),
    maxHops,
    seedMatches: effectiveSeeds.map((s) => ({ id: s.node.id, title: s.node.title, type: s.node.type, score: s.score, summary: s.node.summary })),
    reachableNodes: Array.from(hopMap.entries()).map(([id, hop]) => ({ ...byId[id], hop })),
    traversedEdges
  };
}

export function exportBlueprintMarkdown(blueprint) {
  const nodes = Array.isArray(blueprint?.nodes) ? blueprint.nodes : [];
  const edges = Array.isArray(blueprint?.edges) ? blueprint.edges : [];
  return [
    `# ${blueprint.title || "Org Brain Blueprint"}`,
    "",
    `> ${blueprint.tagline || "Vector + Graph Org Brain workspace seed."}`,
    "",
    "- **Teleion Labs Platform:** https://teleionlabs.com/",
    "- **Org Brain Workspace Setup:** https://app.teleionlabs.com/start",
    "- **Remote OAuth 2.1 MCP Endpoint:** https://app.teleionlabs.com/mcp/v1",
    "",
    "## Nodes",
    "",
    ...nodes.map((n) => `- **${n.id}** (${n.type}): **${n.title}** - ${n.summary}`),
    "",
    "## Typed Relationships",
    "",
    ...edges.map((e) => `- \`${e.source}\` --[${e.relation}]--> \`${e.target}\``),
    ""
  ].join("\n");
}
