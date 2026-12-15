import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import {
  authorizeMcpRequest,
  bearerMatches,
  extractBearer,
  hashMcpToken,
  mcpSecretFromConfig,
  mcpSecretFromEnv,
  mcpSigningSecret,
  pickMcpToken,
  tokensEqual,
} from "./auth.ts";
import {
  JASONOS_PRM_URL,
  authorizationServerMetadata,
  buildAuthorizeRedirect,
  exchangeOAuthToken,
  isHttpsRedirect,
  issueAccessToken,
  parseAuthorizeParams,
  pkceS256,
  protectedResourceMetadata,
  wwwAuthenticate,
} from "./oauth.ts";
import { FYB_TOOL_NAMES } from "./fyb-tools.ts";
import { WEBINAR_TOOL_NAMES } from "./webinars-tools.ts";
import { NETWORK_SCREEN_TOOL_NAMES } from "./network-screen-tools.ts";
import { JASONOS_MCP_INSTRUCTIONS, registerJasonosTools } from "./register.ts";
import { listJasonosAreas } from "./reads.ts";
import { errorResult, jsonResult, sanitizeSearch, uniqueAlerts, uniqueIssueCount } from "./result.ts";
import {
  TODAY_TASK_COLUMNS,
  actionCardBody,
  mergeActionCardLinks,
} from "./operations.ts";
import {
  normalizeBriefMarkdown,
  parseInboxPayload,
  resolvePublishDate,
} from "./publish.ts";

describe("MCP token compare", () => {
  it("accepts matching tokens", () => {
    assert.equal(tokensEqual("abc123", "abc123"), true);
  });

  it("rejects different tokens of the same length", () => {
    assert.equal(tokensEqual("abc123", "abc124"), false);
  });

  it("rejects different lengths without throwing", () => {
    assert.equal(tokensEqual("short", "much-longer-token"), false);
  });
});

describe("pickMcpToken", () => {
  it("prefers Settings over env", () => {
    assert.equal(pickMcpToken(" settings-token ", "env-token"), "settings-token");
  });

  it("falls back to env", () => {
    assert.equal(pickMcpToken("  ", "env-token"), "env-token");
  });
});

describe("extractBearer", () => {
  it("reads a Bearer header", () => {
    assert.equal(extractBearer("Bearer abc"), "abc");
  });

  it("returns undefined without a token", () => {
    assert.equal(extractBearer("Basic abc"), undefined);
    assert.equal(extractBearer(null), undefined);
  });
});

describe("authorizeMcpRequest", () => {
  it("returns 503 when no token is configured", async () => {
    const previous = process.env.JASONOS_MCP_TOKEN;
    delete process.env.JASONOS_MCP_TOKEN;
    try {
      const res = await authorizeMcpRequest(new Request("https://jasonos.vercel.app/api/mcp"));
      assert.ok(res);
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("www-authenticate"), null);
    } finally {
      if (previous === undefined) delete process.env.JASONOS_MCP_TOKEN;
      else process.env.JASONOS_MCP_TOKEN = previous;
    }
  });

  it("returns 401 that points Cowork at path-specific login metadata", async () => {
    const previous = process.env.JASONOS_MCP_TOKEN;
    process.env.JASONOS_MCP_TOKEN = "test-token-value";
    try {
      const res = await authorizeMcpRequest(
        new Request("https://jasonos.vercel.app/api/mcp", {
          headers: { Authorization: "Bearer wrong" },
        })
      );
      assert.ok(res);
      assert.equal(res.status, 401);
      // Node redacts a lone Bearer resource_metadata param. Pairing it with
      // error="invalid_token" keeps the real name on the wire.
      const advertise = res.headers.get("www-authenticate") ?? "";
      assert.match(advertise, /resource_metadata="https:\/\/jasonos\.vercel\.app\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
      const body = (await res.json()) as { resource_metadata?: string };
      assert.equal(body.resource_metadata, JASONOS_PRM_URL);
    } finally {
      if (previous === undefined) delete process.env.JASONOS_MCP_TOKEN;
      else process.env.JASONOS_MCP_TOKEN = previous;
    }
  });

  it("allows a matching bearer token", async () => {
    const previous = process.env.JASONOS_MCP_TOKEN;
    process.env.JASONOS_MCP_TOKEN = "test-token-value";
    try {
      const res = await authorizeMcpRequest(
        new Request("https://jasonos.vercel.app/api/mcp", {
          headers: { Authorization: "Bearer test-token-value" },
        })
      );
      assert.equal(res, null);
    } finally {
      if (previous === undefined) delete process.env.JASONOS_MCP_TOKEN;
      else process.env.JASONOS_MCP_TOKEN = previous;
    }
  });

  it("allows a Cowork login token signed with the Settings password", async () => {
    const previous = process.env.JASONOS_MCP_TOKEN;
    process.env.JASONOS_MCP_TOKEN = "test-token-value";
    try {
      const { access_token } = issueAccessToken("test-token-value");
      const res = await authorizeMcpRequest(
        new Request("https://jasonos.vercel.app/api/mcp", {
          headers: { Authorization: `Bearer ${access_token}` },
        })
      );
      assert.equal(res, null);
    } finally {
      if (previous === undefined) delete process.env.JASONOS_MCP_TOKEN;
      else process.env.JASONOS_MCP_TOKEN = previous;
    }
  });
});

describe("MCP token hashing", () => {
  it("stores a hash and still accepts the plaintext bearer", () => {
    const secret = mcpSecretFromConfig({ access_token_hash: hashMcpToken("settings-token") });
    assert.ok(secret);
    assert.equal(secret.plaintext, undefined);
    assert.equal(bearerMatches(secret, "settings-token"), true);
    assert.equal(bearerMatches(secret, "wrong"), false);
  });

  it("when hash and plaintext disagree, trusts plaintext and marks rewrite", () => {
    const secret = mcpSecretFromConfig({
      access_token: "real-token",
      access_token_hash: hashMcpToken("stale-token"),
    });
    assert.ok(secret);
    assert.equal(secret.rewriteHash, true);
    assert.equal(secret.hash, hashMcpToken("real-token"));
    assert.equal(bearerMatches(secret, "real-token"), true);
    assert.equal(bearerMatches(secret, "stale-token"), false);
  });

  it("accepts a JWT signed with the hash", () => {
    const secret = mcpSecretFromEnv("test-token-value");
    assert.ok(secret);
    const { access_token } = issueAccessToken(mcpSigningSecret(secret));
    assert.equal(bearerMatches(secret, access_token), true);
  });
});

describe("OAuth login helpers", () => {
  it("keeps Cursor's root probe URL out of the Cowork metadata", () => {
    assert.equal(
      wwwAuthenticate(),
      `Bearer error="invalid_token", resource_metadata="${JASONOS_PRM_URL}"`
    );
    assert.equal(JASONOS_PRM_URL, "https://jasonos.vercel.app/.well-known/oauth-protected-resource/api/mcp");
    assert.equal(protectedResourceMetadata().resource, "https://jasonos.vercel.app/api/mcp");
    assert.deepEqual(protectedResourceMetadata().authorization_servers, [
      "https://jasonos.vercel.app/api/mcp/oauth",
    ]);
    assert.equal(
      authorizationServerMetadata().authorization_endpoint,
      "https://jasonos.vercel.app/api/mcp/oauth/authorize"
    );
  });

  it("rejects a bad return address instead of redirecting there", () => {
    const parsed = parseAuthorizeParams(
      new URLSearchParams({
        client_id: "claude",
        redirect_uri: "http://evil.example/callback",
        code_challenge: "a".repeat(43),
        code_challenge_method: "S256",
        response_type: "code",
      })
    );
    assert.equal(parsed.ok, false);
  });

  it("allows https, loopback http, and the Cursor app callback", () => {
    const cursor = "cursor://anysphere.cursor-retrieval/oauth/user-JasonOS/callback";
    assert.equal(isHttpsRedirect("https://claude.ai/api/mcp/auth_callback"), true);
    assert.equal(isHttpsRedirect("http://localhost:8787/callback"), true);
    assert.equal(isHttpsRedirect("http://127.0.0.1:3000/cb"), true);
    assert.equal(isHttpsRedirect(cursor), true);
    assert.equal(isHttpsRedirect("http://evil.example/callback"), false);
    assert.equal(isHttpsRedirect("cursor://evil.example/oauth/callback"), false);
    assert.equal(
      isHttpsRedirect("cursor://anysphere.cursor-retrieval.evil/oauth/callback"),
      false
    );
    assert.equal(isHttpsRedirect("cursor:anysphere.cursor-retrieval/oauth/callback"), false);

    const parsed = parseAuthorizeParams(
      new URLSearchParams({
        client_id: "cursor",
        redirect_uri: cursor,
        code_challenge: "a".repeat(43),
        code_challenge_method: "S256",
        response_type: "code",
      })
    );
    assert.equal(parsed.ok, true);
  });

  it("issues a code and exchanges it with PKCE", () => {
    const secret = "settings-password";
    const verifier = `v${"a".repeat(42)}`;
    const parsed = parseAuthorizeParams(
      new URLSearchParams({
        client_id: "claude",
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        code_challenge: pkceS256(verifier),
        code_challenge_method: "S256",
        response_type: "code",
        state: "abc",
        resource: "https://jasonos.vercel.app/api/mcp",
      })
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const issued = buildAuthorizeRedirect(secret, parsed.value);
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    const code = new URL(issued.redirect).searchParams.get("code") ?? "";
    const ok = exchangeOAuthToken(secret, (key) => {
      if (key === "grant_type") return "authorization_code";
      if (key === "code") return code;
      if (key === "code_verifier") return verifier;
      if (key === "redirect_uri") return parsed.value.redirectUri;
      return "";
    });
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.body.access_token, "string");

    const bad = exchangeOAuthToken(secret, (key) => {
      if (key === "grant_type") return "authorization_code";
      if (key === "code") return code;
      if (key === "code_verifier") return "wrong-verifier-wrong-verifier-wrong";
      if (key === "redirect_uri") return parsed.value.redirectUri;
      return "";
    });
    assert.equal(bad.status, 400);
  });

  it("exchanges a Cursor app callback the same way as an https callback", () => {
    const secret = "settings-password";
    const verifier = `v${"b".repeat(42)}`;
    const redirectUri = "cursor://anysphere.cursor-retrieval/oauth/user-JasonOS/callback";
    const parsed = parseAuthorizeParams(
      new URLSearchParams({
        client_id: "cursor",
        redirect_uri: redirectUri,
        code_challenge: pkceS256(verifier),
        code_challenge_method: "S256",
        response_type: "code",
        state: "cursor-state",
      })
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const issued = buildAuthorizeRedirect(secret, parsed.value);
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    const back = new URL(issued.redirect);
    assert.equal(back.protocol, "cursor:");
    assert.equal(back.hostname, "anysphere.cursor-retrieval");
    assert.equal(back.pathname, "/oauth/user-JasonOS/callback");
    assert.equal(back.searchParams.get("state"), "cursor-state");
    const code = back.searchParams.get("code") ?? "";
    const ok = exchangeOAuthToken(secret, (key) => {
      if (key === "grant_type") return "authorization_code";
      if (key === "code") return code;
      if (key === "code_verifier") return verifier;
      if (key === "redirect_uri") return redirectUri;
      return "";
    });
    assert.equal(ok.status, 200);

    const rejected = exchangeOAuthToken(secret, (key) => {
      if (key === "grant_type") return "authorization_code";
      if (key === "code") return code;
      if (key === "code_verifier") return verifier;
      if (key === "redirect_uri") return "cursor://evil.example/oauth/callback";
      return "";
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.error, "invalid_grant");
  });
});

describe("MCP result helpers", () => {
  it("serializes JSON payloads", () => {
    const result = jsonResult({ ok: true, n: 1 });
    assert.equal(result.content[0]?.type, "text");
    assert.match(result.content[0]?.text ?? "", /"ok": true/);
  });

  it("marks thrown errors", () => {
    const result = errorResult(new Error("nope"));
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /nope/);
  });

  it("strips PostgREST metacharacters from search", () => {
    assert.equal(sanitizeSearch("Ada, Lovelace%"), "Ada Lovelace");
    assert.equal(sanitizeSearch("  (foo)_bar  "), "foo bar");
  });
});

describe("registerJasonosTools", () => {
  it("registers tools on a server without throwing", () => {
    const server = new McpServer({ name: "jasonos-test", version: "0.0.0" });
    registerJasonosTools(server);
    const registered = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools
    );
    for (const name of FYB_TOOL_NAMES) {
      assert.ok(registered.includes(name), `missing ${name}`);
    }
    for (const name of WEBINAR_TOOL_NAMES) {
      assert.ok(registered.includes(name), `missing ${name}`);
    }
    assert.match(JASONOS_MCP_INSTRUCTIONS, /list_webinar_candidates/);
    assert.ok(registered.includes("list_upcoming_meeting_preps"));
    assert.ok(registered.includes("list_playbooks"));
    assert.ok(registered.includes("list_decks"));
    assert.ok(registered.includes("get_deck"));
    assert.ok(registered.includes("create_deck"));
    assert.ok(registered.includes("set_deck_slides"));
    assert.ok(registered.includes("update_playbook_from_deck"));
    assert.ok(registered.includes("create_playbook_from_deck"));
    assert.ok(registered.includes("get_transcript"));
    assert.ok(registered.includes("set_goal"));
    assert.ok(registered.includes("get_person_context"));
    assert.ok(registered.includes("run_ai_help"));
    assert.ok(registered.includes("review_run"));
    assert.ok(registered.includes("get_review"));
    assert.ok(registered.includes("attach_meeting"));
    assert.ok(registered.includes("set_rubric"));
    assert.ok(registered.includes("get_default_rubric"));
    assert.ok(registered.includes("set_default_rubric"));
    assert.ok(registered.includes("attach_transcript"));
    assert.ok(registered.includes("list_recent_notes"));
    assert.ok(!registered.includes("review_meeting"));
    assert.ok(!registered.includes("build_call_sheet"));
    assert.ok(!registered.includes("tailor"));
    assert.ok(!registered.includes("tailor_slides"));
    assert.ok(!registered.includes("list_people_in_motion"));
    assert.ok(registered.includes("add_project_link"));
    assert.ok(registered.includes("list_project_links"));
    assert.ok(registered.includes("create_project"));
    assert.ok(registered.includes("get_project_dashboard"));
    assert.ok(registered.includes("set_project_dashboard"));
    assert.ok(registered.includes("update_project_dashboard_section"));
    assert.ok(registered.includes("list_weekly_provocations"));
    for (const name of NETWORK_SCREEN_TOOL_NAMES) {
      assert.ok(registered.includes(name), `missing ${name}`);
    }
    assert.match(JASONOS_MCP_INSTRUCTIONS, /import_network_screen/);
    assert.ok(registered.includes("get_site_traffic"));
  });
});

describe("JasonOS area map", () => {
  it("points Claude at tools for the main dashboard areas", () => {
    const map = listJasonosAreas();
    const tools = map.areas.flatMap((area) => area.tools);
    assert.ok(tools.includes("get_today"));
    assert.ok(tools.includes("get_outreach_queue"));
    assert.ok(tools.includes("get_inbox_dispatch"));
    assert.ok(tools.includes("get_job_alerts"));
    assert.ok(tools.includes("get_morning_brief"));
    assert.ok(tools.includes("publish_morning_brief"));
    assert.ok(tools.includes("publish_inbox_dispatch"));
    assert.ok(tools.includes("list_webinar_candidates"));
    assert.ok(tools.includes("publish_webinar_session"));
    assert.ok(tools.includes("get_alerts"));
    assert.ok(tools.includes("list_alerts"));
    assert.ok(tools.includes("publish_commitment_check"));
    assert.ok(tools.includes("get_commitment_check"));
    assert.ok(tools.includes("get_fyb_state"));
    assert.ok(tools.includes("upsert_fyb_decision"));
    assert.ok(tools.includes("record_fyb_decision"));
    assert.ok(tools.includes("upsert_fyb_entry"));
    assert.ok(tools.includes("approve_fyb_entry"));
    assert.ok(tools.includes("request_fyb_entry_changes"));
    assert.ok(tools.includes("list_project_links"));
    assert.ok(tools.includes("add_project_link"));
    assert.ok(tools.includes("create_project"));
    assert.ok(tools.includes("get_project_dashboard"));
    assert.ok(tools.includes("set_project_dashboard"));
    assert.ok(tools.includes("update_project_dashboard_section"));
    assert.match(JASONOS_MCP_INSTRUCTIONS, /set_project_dashboard replaces the whole page/);
    assert.match(JASONOS_MCP_INSTRUCTIONS, /update_project_dashboard_section changes one section/);
    assert.ok(tools.includes("list_weekly_provocations"));
    assert.ok(tools.includes("import_network_screen"));
    assert.ok(tools.includes("get_network_screen"));
    assert.ok(tools.includes("list_pending_intros"));
    assert.ok(tools.includes("list_network_bench"));
    assert.ok(tools.includes("get_connections_register"));
    assert.ok(tools.includes("get_site_traffic"));
    assert.ok(tools.includes("upsert_connection_grant"));
    assert.ok(tools.includes("list_upcoming_meeting_preps"));
    assert.ok(tools.includes("list_playbooks"));
    assert.ok(tools.includes("get_deck"));
  });

  it("mentions Live Playbooks and Decks in MCP instructions", () => {
    assert.match(JASONOS_MCP_INSTRUCTIONS, /list_upcoming_meeting_preps/);
    assert.match(JASONOS_MCP_INSTRUCTIONS, /list_playbooks/);
    assert.match(JASONOS_MCP_INSTRUCTIONS, /run_ai_help/);
    assert.match(JASONOS_MCP_INSTRUCTIONS, /review_run/);
  });

  it("bans Supabase execute_sql deletes for morning brief publish", () => {
    assert.match(JASONOS_MCP_INSTRUCTIONS, /publish_morning_brief/);
    assert.match(JASONOS_MCP_INSTRUCTIONS, /Never use Supabase execute_sql/i);
    assert.match(JASONOS_MCP_INSTRUCTIONS, /pending confirmation/i);
  });
});

describe("publisher date and payload helpers", () => {
  it("defaults a missing date to today Eastern", () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    assert.equal(resolvePublishDate(), today);
    assert.equal(resolvePublishDate("  "), today);
  });

  it("accepts today and rejects a far-future date", () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    assert.equal(resolvePublishDate(today), today);
    assert.throws(() => resolvePublishDate("2099-01-01"), /future/);
    assert.throws(() => resolvePublishDate("not-a-date"), /YYYY-MM-DD/);
  });

  it("rejects brief markdown that is too short", () => {
    assert.throws(() => normalizeBriefMarkdown("too short"), /too short/);
    const ok = "A".repeat(80);
    assert.equal(normalizeBriefMarkdown(`  ${ok}  `), ok);
  });

  it("parses inbox JSON and requires a list section", () => {
    const payload = parseInboxPayload(
      JSON.stringify({ boarding: [{ threadId: "1" }], holding: [], noise: [] })
    );
    assert.equal(Array.isArray(payload.boarding), true);
    assert.throws(() => parseInboxPayload("{"), /not valid JSON/);
    assert.throws(() => parseInboxPayload({ configured: true }), /boarding, holding, or noise/);
  });
});

describe("critical alert counting", () => {
  it("counts unique source+title pairs, not log rows", () => {
    assert.equal(
      uniqueIssueCount([
        { source: "Product Health · RS · /admin", title: "down" },
        { source: "Product Health · RS · /admin", title: "down" },
        { source: "Product Health · RS · /console", title: "down" },
      ]),
      2
    );
    assert.equal(uniqueIssueCount([]), 0);
    assert.equal(uniqueIssueCount(null), 0);
  });

  it("returns the unique alert records themselves", () => {
    const alerts = uniqueAlerts([
      { source: "Product Health · RS · /admin", title: "down", id: "1" },
      { source: "Product Health · RS · /admin", title: "down", id: "2" },
      { source: "Product Health · RS · /console", title: "down", id: "3" },
    ]);
    assert.equal(alerts.length, 2);
    assert.equal(alerts[0]?.id, "1");
    assert.equal(alerts[1]?.id, "3");
  });
});

describe("Today task columns", () => {
  it("does not select sub_track on today_task_instances", () => {
    assert.equal(TODAY_TASK_COLUMNS.includes("sub_track"), false);
    assert.match(TODAY_TASK_COLUMNS, /name_snapshot/);
  });
});

describe("add_action_card / update_card links", () => {
  it("add_action_card with links only", () => {
    const body = actionCardBody({
      links: [{ label: "Fuck You Batman", href: "/projects/fuck-you-batman" }],
    });
    assert.deepEqual(body, {
      links: [{ label: "Fuck You Batman", href: "/projects/fuck-you-batman" }],
    });
  });

  it("add_action_card with draft and links", () => {
    const body = actionCardBody({
      draft: "Open the project",
      links: [
        { label: "Live", href: "https://jasonos.vercel.app/projects/fuck-you-batman" },
        { label: "Email Jason", href: "mailto:jason@kupermanadvisors.com" },
      ],
    });
    assert.deepEqual(body, {
      draft: "Open the project",
      links: [
        { label: "Live", href: "https://jasonos.vercel.app/projects/fuck-you-batman" },
        { label: "Email Jason", href: "mailto:jason@kupermanadvisors.com" },
      ],
    });
  });

  it("update_card replacing links while keeping draft", () => {
    const merged = mergeActionCardLinks(
      {
        draft: "Keep this draft",
        context: "other key",
        links: [{ label: "Old", href: "https://example.com/old" }],
      },
      [{ label: "New", href: "/projects/fuck-you-batman" }]
    );
    assert.equal(merged.draft, "Keep this draft");
    assert.equal(merged.context, "other key");
    assert.deepEqual(merged.links, [
      { label: "New", href: "/projects/fuck-you-batman" },
    ]);
  });

  it("an href starting with javascript: is rejected", () => {
    assert.throws(
      () =>
        actionCardBody({
          links: [{ label: "xss", href: "javascript:alert(1)" }],
        }),
      /https:\/\/, \/, or mailto/
    );
    assert.throws(
      () =>
        mergeActionCardLinks({ draft: "safe" }, [
          { label: "xss", href: "javascript:alert(1)" },
        ]),
      /Rejected: javascript:alert\(1\)/
    );
  });
});

