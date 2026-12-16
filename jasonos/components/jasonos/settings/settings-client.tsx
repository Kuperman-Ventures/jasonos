"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Database,
  KeyRound,
  Mail,
  PlugZap,
  Radio,
  RefreshCw,
  ShieldCheck,
  Wifi,
  XCircle,
  Copy,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/jasonos/logo";
import { Banner } from "@/components/jasonos/brand/status";
import { PageHeader } from "@/components/jasonos/brand/page-header";
import { PasskeysCard } from "@/components/jasonos/settings/passkeys-card";
import { RubricEditor } from "@/components/jasonos/live/rubric-editor";
import { RelationshipBriefSection } from "@/components/jasonos/settings/relationship-brief-section";
import { getDefaultRubric, setDefaultRubric } from "@/lib/server-actions/decks";
import {
  SERVICE_DEFINITIONS,
  serviceLogoUrl,
  type ServiceDefinition,
} from "@/lib/settings/services";
import type { SettingsPayload, ServiceConnection } from "@/lib/settings/data";
import { googleMailboxHealth } from "@/lib/settings/google-status";

const CONNECTION_ICONS = {
  env_var: ShieldCheck,
  mcp: Wifi,
  webhook: Radio,
  api_key: KeyRound,
  oauth: PlugZap,
} as const;

interface BillingPreview {
  stripe: {
    configured: boolean;
    mtd: number;
    prevPeriodMtd: number;
    outstandingInvoices: number;
    currency: string;
  };
  lemonSqueezy: {
    configured: boolean;
    mrr: number;
    thirtyDayRevenue: number;
    thirtyDaySales: number;
    activeSubscribers: number;
    trialingSubscribers: number;
    trialsExpiring48h: number;
    storeName?: string;
  };
}

interface SettingsClientProps {
  initialSettings: SettingsPayload;
  billing: BillingPreview;
}

export function SettingsClient({
  initialSettings,
  billing,
}: SettingsClientProps) {
  const [settings, setSettings] = useState(initialSettings);
  useEffect(() => {
    setSettings(initialSettings);
  }, [initialSettings]);
  const [followupPrompt, setFollowupPrompt] = useState(
    initialSettings.meetingFollowupPrompt
  );
  const [followupPromptCustom, setFollowupPromptCustom] = useState(
    initialSettings.meetingFollowupPromptCustom
  );
  const [isChecking, startChecking] = useTransition();
  const [isSavingFollowupPrompt, startSavingFollowupPrompt] = useTransition();
  const [defaultRubric, setDefaultRubricLines] = useState<string[]>([]);
  const [defaultRubricLoaded, setDefaultRubricLoaded] = useState(false);
  const searchParams = useSearchParams();
  const router = useRouter();

  useEffect(() => {
    void getDefaultRubric().then((result) => {
      if (result.ok) {
        setDefaultRubricLines(result.rubric);
      } else {
        toast.error(result.error);
      }
      setDefaultRubricLoaded(true);
    });
  }, []);

  useEffect(() => {
    const connected = searchParams.get("google_gmail_connected") === "1";
    const advisors = searchParams.get("google_connected") === "1";
    const error = searchParams.get("google_error");
    const outlookConnected = searchParams.get("outlook_connected") === "1";
    const outlookError = searchParams.get("outlook_error");
    const wisprConnected = searchParams.get("wispr_connected") === "1";
    const wisprError = searchParams.get("wispr_error");
    if (
      !connected &&
      !advisors &&
      !error &&
      !outlookConnected &&
      !outlookError &&
      !wisprConnected &&
      !wisprError
    ) {
      return;
    }
    if (connected) {
      toast.success("Personal Gmail connected", {
        description: "Hit Sync in the top bar. Calendar and sent mail on jasonkuperman@gmail.com will come through.",
      });
    } else if (advisors) {
      toast.success("Advisors Google connected");
    } else if (error) {
      toast.error("Google connect failed", { description: error });
    }
    if (outlookConnected) {
      toast.success("Outlook connected", {
        description:
          "Hit Sync in the top bar. Sent and inbox mail on jason.kuperman@outlook.com will come through.",
      });
    } else if (outlookError) {
      toast.error("Outlook connect failed", { description: outlookError });
    }
    if (wisprConnected) {
      toast.success("Wispr Notetaker connected", {
        description:
          "Draft email, Meeting Follow Ups, and Commitments can read Wispr notes alongside Granola.",
      });
    } else if (wisprError) {
      toast.error("Wispr connect failed", { description: wisprError });
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("google_gmail_connected");
    url.searchParams.delete("google_connected");
    url.searchParams.delete("google_error");
    url.searchParams.delete("outlook_connected");
    url.searchParams.delete("outlook_error");
    url.searchParams.delete("wispr_connected");
    url.searchParams.delete("wispr_error");
    router.replace(url.pathname + url.search, { scroll: false });
  }, [searchParams, router]);

  const summary = useMemo<{
    total: number;
    connected: number;
    status: "healthy" | "issues" | "critical";
  }>(() => {
    const active = settings.services.filter((service) => service.enabled !== false);
    const connected = active.filter((service) => service.status === "connected").length;
    const down = active.filter((service) => service.health_status === "down").length;
    const degraded = active.filter(
      (service) => service.health_status === "degraded" || service.status === "expired"
    ).length;
    return {
      total: active.length,
      connected,
      status: down ? "critical" : degraded ? "issues" : "healthy",
    };
  }, [settings.services]);

  const refreshAll = () => {
    startChecking(async () => {
      const res = await fetch("/api/settings/health-check-all", { method: "POST" });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        summary?: {
          checked_at: string;
          connected: number;
          healthy: number;
          degraded: number;
          down: number;
          skipped?: number;
        };
        error?: string;
      };
      if (!res.ok || !payload.ok || !payload.summary) {
        toast.error("Health check failed", { description: payload.error ?? "Please try again." });
        return;
      }
      setSettings((current) => ({
        ...current,
        lastChecked: payload.summary?.checked_at ?? new Date().toISOString(),
      }));
      const skipped = payload.summary.skipped ?? 0;
      toast.success("Health checks complete", {
        description: `${payload.summary.healthy} healthy, ${payload.summary.degraded} degraded, ${payload.summary.down} down${skipped ? `, ${skipped} off` : ""}.`,
      });
      router.refresh();
    });
  };

  const saveFollowupPrompt = (opts?: { reset?: boolean }) => {
    startSavingFollowupPrompt(async () => {
      const res = await fetch("/api/settings/save-meeting-followup-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          opts?.reset
            ? { prompt: "", reset: true }
            : { prompt: followupPrompt }
        ),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        prompt?: string;
        custom?: boolean;
        error?: string;
      };
      if (!res.ok || !payload.ok || !payload.prompt) {
        toast.error("Follow Up prompt save failed", {
          description: payload.error ?? "Please try again.",
        });
        return;
      }
      setFollowupPrompt(payload.prompt);
      setFollowupPromptCustom(Boolean(payload.custom));
      toast.success(
        opts?.reset ? "Follow Up prompt reset to default" : "Follow Up prompt saved"
      );
    });
  };

  return (
    <div className="mx-auto max-w-[1200px] space-y-6 px-4 py-6">
      <PageHeader
        mark={<Logo size={40} className="mt-1" />}
        title="Settings"
        description="Manage JasonOS integrations, Dispatch, and your saved prompts."
      />

      {settings.authRequired ? (
        <Banner rung={2}>
          Sign in is required to save Settings. If you still see this, unlock JasonOS again.
        </Banner>
      ) : (
        <PasskeysCard />
      )}

      <HealthBar
        connected={summary.connected}
        total={summary.total}
        status={summary.status}
        lastChecked={settings.lastChecked}
        isChecking={isChecking}
        onCheckAll={refreshAll}
      />

      <MailAccountsCard
        accounts={settings.googleAccounts}
        outlook={settings.outlookAccount}
        analytics={settings.analytics}
      />

      <LiveDataPreview billing={billing} onRefresh={() => window.location.reload()} />

      <section className="space-y-3">
        <SectionHeading
          title="Connected Services"
          description="Turn a service off to skip it on Sync. Off does not wipe saved keys."
        />
        <div className="grid gap-3 lg:grid-cols-2">
          {settings.services.map((connection) => (
            <ServiceCard
              key={connection.service_name}
              connection={connection}
              dispatchSummary={settings.dispatch}
              onChange={(next) =>
                setSettings((current) => ({
                  ...current,
                  services: current.services.map((service) =>
                    service.service_name === next.service_name ? next : service
                  ),
                }))
              }
            />
          ))}
        </div>
      </section>


      <section id="follow-up-prompt" className="rounded-xl border bg-card">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight">
                Follow Up draft prompt
              </h2>
              {followupPromptCustom ? (
                <Badge variant="outline" className="border-[var(--jos-line)] bg-rung-done">
                  Custom
                </Badge>
              ) : (
                <Badge variant="outline">Default</Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Guidance for meeting Follow Up emails on the Follow Up tab. Jason
              identity and no-AI-slop rules still wrap this. Placeholders filled
              at draft time:{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                {"{{firstName}}"}
              </code>
              ,{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                {"{{greeting}}"}
              </code>
              ,{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                {"{{whenPhrase}}"}
              </code>
              .
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setFollowupPrompt(initialSettings.meetingFollowupPromptDefault);
                saveFollowupPrompt({ reset: true });
              }}
              disabled={isSavingFollowupPrompt || !followupPromptCustom}
            >
              Reset default
            </Button>
            <Button
              size="sm"
              onClick={() => saveFollowupPrompt()}
              disabled={isSavingFollowupPrompt}
            >
              {isSavingFollowupPrompt ? "Saving..." : "Save prompt"}
            </Button>
          </div>
        </header>
        <div className="p-4">
          <Textarea
            value={followupPrompt}
            onChange={(event) => setFollowupPrompt(event.target.value)}
            spellCheck
            className="min-h-[320px] font-mono text-[12px] leading-relaxed"
            aria-label="Follow Up draft prompt"
          />
          <p className="mt-2 text-[11px] text-muted-foreground">
            Next Draft on a Follow Up card uses whatever is saved here. Empty
            save restores the default.
          </p>
        </div>
      </section>

      <RelationshipBriefSection initial={initialSettings} />

      <section id="live" className="rounded-xl border bg-card p-4">
        <SectionHeading
          title="Live"
          description="Defaults for playbooks and decks you create from scratch."
        />
        {defaultRubricLoaded ? (
          <RubricEditor
            title="Default rubric"
            note="Used by new playbooks and decks made from scratch. Changing it does not change existing ones."
            lines={defaultRubric}
            onSave={async (lines) => {
              const result = await setDefaultRubric(lines);
              if (!result.ok) return { ok: false, error: result.error };
              setDefaultRubricLines(result.rubric);
              toast.success("Default rubric saved");
              return { ok: true };
            }}
          />
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">Loading default rubric…</p>
        )}
      </section>

      <section className="rounded-xl border bg-card p-4">
        <SectionHeading
          title="Data & Account"
          description="Export and data-clearing controls will live here once account flows are enabled."
        />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="outline" disabled>Export all data</Button>
          <Button variant="destructive" disabled>Clear account data</Button>
        </div>
      </section>
    </div>
  );
}

function MailAccountsCard({
  accounts,
  outlook,
  analytics,
}: {
  accounts: SettingsPayload["googleAccounts"];
  outlook: SettingsPayload["outlookAccount"];
  analytics: SettingsPayload["analytics"];
}) {
  const advisorsHealth = googleMailboxHealth({
    connected: accounts.advisorsConnected,
    needsReconnect: accounts.advisorsNeedsReconnect,
    missingScopes: accounts.advisorsMissingScopes,
  });
  const gmailHealth = googleMailboxHealth({
    connected: accounts.gmailConnected,
    needsReconnect: accounts.gmailNeedsReconnect,
    missingScopes: accounts.gmailMissingScopes,
  });
  const outlookHealth = googleMailboxHealth({
    connected: outlook.connected,
    needsReconnect: outlook.needsReconnect,
    missingScopes: outlook.missingScopes,
  });
  const expiredLabels = [
    advisorsHealth === "expired" ? "Advisors Google" : null,
    gmailHealth === "expired" ? "Personal Gmail" : null,
    outlookHealth === "expired" ? "Outlook" : null,
  ].filter((label): label is string => Boolean(label));
  const limitedLabels = [
    advisorsHealth === "limited" ? "Advisors Google" : null,
    gmailHealth === "limited" ? "Personal Gmail" : null,
    outlookHealth === "limited" ? "Outlook" : null,
  ].filter((label): label is string => Boolean(label));
  const missingLabels = [
    advisorsHealth === "not_connected" ? "Advisors Google" : null,
    gmailHealth === "not_connected" ? "Personal Gmail" : null,
    outlookHealth === "not_connected" ? "Outlook" : null,
  ].filter((label): label is string => Boolean(label));
  const connectedCount = [advisorsHealth, gmailHealth, outlookHealth].filter(
    (health) => health === "connected"
  ).length;
  const expiredEmails = [
    gmailHealth === "expired" ? "jasonkuperman@gmail.com" : null,
    advisorsHealth === "expired" ? "jason@kupermanadvisors.com" : null,
    outlookHealth === "expired" ? "jason.kuperman@outlook.com" : null,
  ].filter((value): value is string => Boolean(value));
  const limitedErrors = [
    advisorsHealth === "limited" ? accounts.advisorsError : null,
    gmailHealth === "limited" ? accounts.gmailError : null,
    outlookHealth === "limited" ? outlook.error : null,
  ].filter((value): value is string => Boolean(value));

  return (
    <section id="google-accounts" className="rounded-xl border bg-card p-4">
      <div className="flex items-start gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-lg border bg-background/60">
          <Mail className="h-4 w-4 text-rung-3" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold tracking-tight">Mail accounts</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Sync reads mail from each connected account. Advisors and Personal Gmail
            are separate Google logins — sharing a calendar is not enough. Outlook.com
            uses Microsoft and is separate from those Gmail forwards. Meet invites and
            Browning meeting reminders send from the Advisors calendar/Gmail. Status
            below checks sign-in and required permissions (including Gmail send),
            including when Settings is in preview.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {connectedCount} of 3 connected
            {limitedLabels.length
              ? ` · ${limitedLabels.length} missing permissions`
              : ""}
            {expiredLabels.length ? ` · ${expiredLabels.length} sign-in expired` : ""}
            {missingLabels.length ? ` · ${missingLabels.length} not connected` : ""}
          </p>
        </div>
      </div>

      {limitedLabels.length ? (
        <div className="mt-4 rounded-lg border border-[var(--jos-line)] bg-rung-2 px-3 py-2 text-sm ">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">
                {limitedLabels.join(" and ")} missing permissions
              </p>
              <p className="mt-1 text-xs text-rung-ink">
                {limitedErrors.join(" ") ||
                  "Reconnect below and allow every permission JasonOS requests. A green “connected” sign-in is not enough if send/read scopes are missing."}
              </p>
            </div>
          </div>
        </div>
      ) : expiredLabels.length ? (
        <div className="mt-4 rounded-lg border border-[var(--jos-line)] bg-rung-2 px-3 py-2 text-sm ">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">
                {expiredLabels.join(" and ")} sign-in expired
              </p>
              <p className="mt-1 text-xs text-rung-ink">
                Sync cannot read {expiredEmails.join(" or ")} until you reconnect below.
              </p>
            </div>
          </div>
        </div>
      ) : advisorsHealth === "not_connected" && gmailHealth === "not_connected" ? (
        <div className="mt-4 rounded-lg border border-[var(--jos-line)] bg-rung-2 px-3 py-2 text-sm ">
          Neither Google account is connected. Sync cannot read Gmail or Google
          Calendar until you connect them below.
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <MailAccountRow
          id="advisors-google"
          label="Advisors"
          email="jason@kupermanadvisors.com"
          connected={accounts.advisorsConnected}
          needsReconnect={accounts.advisorsNeedsReconnect}
          missingScopes={accounts.advisorsMissingScopes}
          connectedEmail={accounts.advisorsEmail}
          error={accounts.advisorsError}
          href="/api/auth/google"
          connectLabel="Connect Advisors Google"
          reconnectLabel="Reconnect Advisors Google"
        />
        <div
          className={cn(
            "rounded-lg border px-3 py-3 lg:col-span-3",
            analytics.ok ? "border-[var(--jos-line)]" : "border-[var(--jos-line)] bg-rung-2"
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            <div className="text-sm font-medium">Google Analytics</div>
            <Badge
              variant="outline"
              className={cn(
                "border-[var(--jos-line)]",
                analytics.ok ? "bg-rung-done" : "bg-rung-2"
              )}
            >
              {analytics.ok ? "can read" : analytics.permission ? "permission allowed, read blocked" : "not allowed yet"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-foreground/90">{analytics.message}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            A green Connected badge on Advisors Google only means mail and calendar are allowed.
            The traffic dashboard also needs Google Analytics.
          </p>
          {analytics.links.length ? (
            <ul className="mt-2 space-y-1 text-xs">
              {analytics.links.map((link) => (
                <li key={link.href}>
                  <a href={link.href} className="underline" target="_blank" rel="noreferrer">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <MailAccountRow
          id="personal-gmail"
          label="Personal Gmail"
          email="jasonkuperman@gmail.com"
          connected={accounts.gmailConnected}
          needsReconnect={accounts.gmailNeedsReconnect}
          missingScopes={accounts.gmailMissingScopes}
          connectedEmail={accounts.gmailEmail}
          error={accounts.gmailError}
          href="/api/auth/google?account=gmail"
          connectLabel="Connect personal Gmail"
          reconnectLabel="Reconnect personal Gmail"
        />
        <MailAccountRow
          id="outlook"
          label="Outlook"
          email="jason.kuperman@outlook.com"
          connected={outlook.connected}
          needsReconnect={outlook.needsReconnect}
          missingScopes={outlook.missingScopes}
          connectedEmail={outlook.email}
          error={outlook.error}
          href="/api/auth/microsoft"
          connectLabel="Connect Outlook"
          reconnectLabel="Reconnect Outlook"
          connectDisabled={!outlook.oauthConfigured && !outlook.connected}
          connectedDetail="Sign-in is valid. Sync can read sent, inbox, and other folders on this account."
          missingDetail={
            outlook.oauthConfigured
              ? "Not connected. Sync skips Outlook until you connect this mailbox."
              : "Add MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET on Vercel, then connect this mailbox."
          }
        />
      </div>
    </section>
  );
}

function MailAccountRow({
  id,
  label,
  email,
  connected,
  needsReconnect,
  missingScopes,
  connectedEmail,
  error,
  href,
  connectLabel,
  reconnectLabel,
  connectDisabled = false,
  connectedDetail = "Sign-in is valid with every required permission (mail read/send and calendar where applicable).",
  missingDetail = "Not connected. Sync cannot read this mailbox or calendar.",
}: {
  id: string;
  label: string;
  email: string;
  connected: boolean;
  needsReconnect?: boolean;
  missingScopes?: string[];
  connectedEmail: string | null;
  error?: string | null;
  href: string;
  connectLabel: string;
  reconnectLabel: string;
  connectDisabled?: boolean;
  connectedDetail?: string;
  missingDetail?: string;
}) {
  const health = googleMailboxHealth({
    connected,
    needsReconnect: Boolean(needsReconnect),
    missingScopes,
  });
  const problem = health === "expired" || health === "limited";

  return (
    <div
      id={id}
      className={cn(
        "flex flex-col gap-3 rounded-lg border bg-background/40 px-3 py-3 sm:flex-row sm:items-center sm:justify-between",
        problem && "border-[var(--jos-line)] bg-rung-2",
        health === "not_connected" && "border-border",
        health === "connected" && "border-[var(--jos-line)]"
      )}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-sm font-medium">{label}</div>
          {health === "limited" ? (
            <Badge variant="outline" className="border-[var(--jos-line)] bg-rung-2 ">
              missing permissions
            </Badge>
          ) : health === "expired" ? (
            <Badge variant="outline" className="border-[var(--jos-line)] bg-rung-2 ">
              sign-in expired
            </Badge>
          ) : health === "connected" ? (
            <Badge variant="outline" className="border-[var(--jos-line)] bg-rung-done">
              connected
            </Badge>
          ) : (
            <Badge variant="outline" className="border-border text-muted-foreground">
              not connected
            </Badge>
          )}
        </div>
        <div className="mt-1 truncate text-xs text-foreground/80">
          {connectedEmail ?? email}
        </div>
        <p className={cn("mt-1 text-xs", problem ? "text-rung-ink" : "text-muted-foreground")}>
          {health === "limited"
            ? error ??
              "Missing required permissions. Reconnect and allow every permission JasonOS requests."
            : health === "expired"
              ? error ??
                "Sign-in expired. Mail on this account will not sync until you reconnect."
              : health === "connected"
                ? connectedDetail
                : missingDetail}
        </p>
      </div>
      {health === "not_connected" && connectDisabled ? (
        <span className="shrink-0 text-center text-[11px] font-medium text-muted-foreground">
          Needs Azure app
        </span>
      ) : (
        <a
          href={href}
          className={cn(
            "shrink-0 rounded-md px-3 py-1.5 text-center text-[11px] font-medium",
            problem
              ? "bg-rung-2 hover:bg-rung-2"
              : health === "connected"
                ? "text-muted-foreground hover:text-foreground hover:underline"
                : "border hover:bg-muted"
          )}
        >
          {health === "not_connected"
            ? connectLabel
            : problem
              ? reconnectLabel
              : "Reconnect"}
        </a>
      )}
    </div>
  );
}

function HealthBar({
  connected,
  total,
  status,
  lastChecked,
  isChecking,
  onCheckAll,
}: {
  connected: number;
  total: number;
  status: "healthy" | "issues" | "critical";
  lastChecked: string | null;
  isChecking: boolean;
  onCheckAll: () => void;
}) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "grid h-10 w-10 place-items-center rounded-full border",
              status === "healthy" && "border-[var(--jos-line)] bg-rung-done ",
              status === "issues" && "border-[var(--jos-line)] bg-rung-2 ",
              status === "critical" && "border-rung-1 bg-rung-1 "
            )}
          >
            {status === "critical" ? <XCircle /> : status === "issues" ? <AlertTriangle /> : <CheckCircle2 />}
          </div>
          <div>
            <div className="text-lg font-semibold tracking-tight">
              {connected} of {total} services connected
            </div>
            <div className="text-xs text-muted-foreground">
              Overall health: {status} · Last checked{" "}
              {lastChecked ? formatDistanceToNow(new Date(lastChecked), { addSuffix: true }) : "not yet"}
            </div>
          </div>
        </div>
        <Button onClick={onCheckAll} disabled={isChecking} className="gap-2">
          <RefreshCw className={cn("h-4 w-4", isChecking && "animate-spin")} />
          {isChecking ? "Checking..." : "Check All"}
        </Button>
      </div>
    </section>
  );
}

function LiveDataPreview({ billing, onRefresh }: { billing: BillingPreview; onRefresh: () => void }) {
  return (
    <section className="space-y-3">
      <SectionHeading
        title="Live Data Preview"
        description="Billing data cards remain visible here, with expandable details and refresh controls."
      />
      <div className="grid gap-3 md:grid-cols-2">
        <details className="group rounded-xl border bg-card p-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Database className="h-4 w-4 text-rung-3" />
                Stripe Revenue
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {billing.stripe.configured ? fmtUsd(billing.stripe.mtd) : "Not configured"} MTD
              </p>
            </div>
            <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <Separator className="my-3" />
          <MetricRows
            rows={[
              ["Previous period MTD", fmtUsd(billing.stripe.prevPeriodMtd)],
              ["Outstanding invoices", fmtUsd(billing.stripe.outstandingInvoices)],
              ["Currency", billing.stripe.currency.toUpperCase()],
            ]}
          />
          <Button size="sm" variant="outline" className="mt-3" onClick={onRefresh}>
            Refresh
          </Button>
        </details>

        <details className="group rounded-xl border bg-card p-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Database className="h-4 w-4 text-rung-ink" />
                Lemon Squeezy
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {billing.lemonSqueezy.configured ? fmtUsd(billing.lemonSqueezy.mrr) : "Not configured"} MRR
              </p>
            </div>
            <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <Separator className="my-3" />
          <MetricRows
            rows={[
              ["Store", billing.lemonSqueezy.storeName ?? "gtmtools.io"],
              ["30-day revenue", fmtUsd(billing.lemonSqueezy.thirtyDayRevenue)],
              ["30-day sales", String(billing.lemonSqueezy.thirtyDaySales)],
              ["Active / trialing", `${billing.lemonSqueezy.activeSubscribers} / ${billing.lemonSqueezy.trialingSubscribers}`],
              ["Trials expiring 48h", String(billing.lemonSqueezy.trialsExpiring48h)],
            ]}
          />
          <Button size="sm" variant="outline" className="mt-3" onClick={onRefresh}>
            Refresh
          </Button>
        </details>
      </div>
    </section>
  );
}

function ServiceCard({
  connection,
  dispatchSummary,
  onChange,
}: {
  connection: ServiceConnection;
  dispatchSummary: SettingsPayload["dispatch"];
  onChange: (connection: ServiceConnection) => void;
}) {
  const definition = SERVICE_DEFINITIONS.find((service) => service.name === connection.service_name)!;
  const [expanded, setExpanded] = useState(false);
  const [credentials, setCredentials] = useState<Record<string, string>>(() => {
    if (connection.service_name === "dispatch") {
      return {
        enabled: String(connection.config.enabled ?? true),
        polling_interval_minutes: String(connection.config.polling_interval_minutes ?? 2),
      };
    }
    if (connection.service_name === "beeper" || connection.service_name === "prioritize") {
      const base =
        typeof connection.config?.base_url === "string"
          ? connection.config.base_url.trim()
          : "";
      return base ? { base_url: base } : {};
    }
    return {} as Record<string, string>;
  });
  const [isPending, startTransition] = useTransition();
  const [mcpPassword, setMcpPassword] = useState("");
  const FallbackIcon = CONNECTION_ICONS[definition.connectionType];
  const isOn = connection.enabled !== false;

  const setEnabled = (enabled: boolean) => {
    startTransition(async () => {
      const res = await fetch("/api/settings/set-enabled", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service_name: definition.name, enabled }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        enabled?: boolean;
        status?: ServiceConnection["status"];
        health_status?: ServiceConnection["health_status"];
        message?: string;
        error?: string;
      };
      if (!res.ok || !payload.ok) {
        toast.error("Could not update connection", {
          description: payload.error ?? "Please try again.",
        });
        return;
      }
      const now = new Date().toISOString();
      if (!enabled) setExpanded(false);
      onChange({
        ...connection,
        enabled: payload.enabled ?? enabled,
        status: payload.status ?? (enabled ? connection.status : "disabled"),
        health_status: payload.health_status ?? (enabled ? connection.health_status : "unknown"),
        health_details: payload.message ?? null,
        error_message: enabled ? connection.error_message : null,
        last_health_check: now,
      });
      toast.success(payload.message ?? (enabled ? "Turned on" : "Turned off"));
    });
  };

  const test = () => {
    startTransition(async () => {
      const res = await fetch("/api/settings/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service_name: definition.name, credentials }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        health_status?: ServiceConnection["health_status"];
        status?: ServiceConnection["status"];
      };
      toast[payload.success ? "success" : "error"](payload.message ?? "Connection test complete");
      const now = new Date().toISOString();
      onChange({
        ...connection,
        enabled: true,
        status: payload.success
          ? (payload.status ?? "connected")
          : payload.status === "expired"
            ? "expired"
            : connection.status === "not_configured"
              ? "not_configured"
              : "error",
        health_status: payload.health_status ?? (payload.success ? "healthy" : "down"),
        health_details: payload.message ?? null,
        // Clear the sticky error badge text on success; keep/replace it on failure.
        error_message: payload.success ? null : payload.message ?? connection.error_message,
        last_health_check: now,
        connected_at: payload.success ? connection.connected_at ?? now : connection.connected_at,
      });
    });
  };

  const save = (disconnect = false) => {
    startTransition(async () => {
      const res = await fetch("/api/settings/save-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service_name: definition.name, credentials, disconnect }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: ServiceConnection["status"];
        message?: string;
        api_key_masked?: string;
        health_status?: ServiceConnection["health_status"];
        error?: string;
      };
      if (!res.ok || !payload.ok) {
        toast.error("Connection save failed", { description: payload.error ?? "Please try again." });
        return;
      }
      const now = new Date().toISOString();
      onChange({
        ...connection,
        enabled: disconnect ? connection.enabled : true,
        status: payload.status ?? connection.status,
        api_key_masked: payload.api_key_masked ?? (disconnect ? null : connection.api_key_masked),
        connected_at: payload.status === "connected" ? now : null,
        last_health_check: now,
        health_status: payload.health_status ?? connection.health_status,
        health_details: payload.message ?? null,
        error_message: payload.status === "error" ? payload.message ?? null : null,
        config: definition.name === "dispatch" ? credentials : connection.config,
      });
      setExpanded(false);
      toast.success(payload.message ?? "Connection saved");
    });
  };

  return (
    <article
      className={cn(
        "rounded-xl border bg-card p-4",
        !isOn && "opacity-70"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 gap-3">
          <ServiceMark definition={definition} FallbackIcon={FallbackIcon} />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold tracking-tight">{definition.label}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground/70">Needs:</span>{" "}
              {definition.setup}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground/80">
              {labelConnectionType(definition.connectionType)}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <StatusBadge status={badgeStatus(connection)} />
          <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span>{isOn ? "On" : "Off"}</span>
            <Switch
              checked={isOn}
              disabled={isPending}
              aria-label={`${definition.label} ${isOn ? "on" : "off"}`}
              onCheckedChange={setEnabled}
            />
          </label>
        </div>
      </div>

      <p className="mt-3 text-sm leading-relaxed text-foreground/85">{definition.description}</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {definition.features.map((feature) => (
          <Badge key={feature} variant="outline" className="text-[10px] text-muted-foreground">
            {feature}
          </Badge>
        ))}
      </div>

      <div className="mt-3 text-xs text-muted-foreground">
        {isOn ? (
          <>
            Last checked:{" "}
            {connection.last_health_check
              ? formatDistanceToNow(new Date(connection.last_health_check), { addSuffix: true })
              : "not yet"}
            {connection.api_key_masked ? ` · Key ${connection.api_key_masked}` : ""}
          </>
        ) : (
          <>Off — skipped on Sync{connection.api_key_masked ? ` · Key ${connection.api_key_masked}` : ""}</>
        )}
      </div>

      {isOn &&
      (connection.error_message ||
        (connection.health_status &&
          connection.health_status !== "healthy" &&
          connection.health_details)) ? (
        <p
          className={cn(
            "mt-2 text-xs",
            connection.status === "expired" || connection.health_status === "down"
              ? "text-rung-ink"
              : "text-muted-foreground"
          )}
        >
          {connection.error_message ?? connection.health_details}
        </p>
      ) : null}

      {definition.name === "gmail" || definition.name === "google_calendar" ? (
        connection.status === "expired" || connection.status === "not_configured" ? (
          <a
            href="#google-accounts"
            className="mt-2 inline-block text-xs font-medium text-rung-ink hover:underline"
          >
            Fix this in Mail accounts
          </a>
        ) : null
      ) : null}

      {definition.name === "wispr" ? (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-muted-foreground">
            Sign in with the Wispr Flow account that holds your Notetaker meetings. Cloud Sync /
            Notetaker must be on in Wispr. Runs next to Granola until you switch fully.
          </p>
          {connection.status !== "connected" ? (
            <Button size="sm" render={<a href="/api/auth/wispr" />}>
              Connect Wispr
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" render={<a href="/api/auth/wispr" />}>
                Reconnect
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {definition.connectionType === "mcp" ? (
        <p className="mt-2 text-xs text-muted-foreground">Managed via Cursor MCP.</p>
      ) : null}

      {definition.name === "jasonos_mcp" ? (
        <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
          <li>Click Configure, then Generate password, then Copy password, then Save.</li>
          <li>Cursor: Settings → MCP, add jasonos, paste that password where the guide says YOUR_PASSWORD.</li>
          <li>
            Claude Cowork: Settings → Connectors → Add custom connector. Name it JasonOS. URL:{" "}
            https://jasonos.vercel.app/api/mcp. When the browser asks, paste the same password.
          </li>
          <li>Start a new chat and ask: What is on my plate in JasonOS today?</li>
        </ol>
      ) : null}

      {definition.name === "dispatch" ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {dispatchSummary.pendingCount} pending · last completed{" "}
          {dispatchSummary.lastCompletedAt
            ? formatDistanceToNow(new Date(dispatchSummary.lastCompletedAt), { addSuffix: true })
            : "never"}
        </p>
      ) : null}

      {expanded ? (
        <div className="mt-4 rounded-lg border bg-background/40 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {(definition.fields ?? []).map((field) => (
              field.name === "polling_interval_minutes" ? (
                <label key={field.name} className="text-xs">
                  <span className="mb-1 block text-muted-foreground">{field.label}</span>
                  <Select
                    value={credentials[field.name] ?? "2"}
                    onValueChange={(value) => {
                      if (value) setCredentials((current) => ({ ...current, [field.name]: value }));
                    }}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["1", "2", "3", "5"].map((value) => (
                        <SelectItem key={value} value={value}>{value} min</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ) : field.name === "enabled" ? (
                <label key={field.name} className="text-xs">
                  <span className="mb-1 block text-muted-foreground">{field.label}</span>
                  <Select
                    value={credentials[field.name] ?? "true"}
                    onValueChange={(value) => {
                      if (value) setCredentials((current) => ({ ...current, [field.name]: value }));
                    }}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="true">Enabled</SelectItem>
                      <SelectItem value="false">Disabled</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
              ) : (
                <label key={field.name} className="text-xs">
                  <span className="mb-1 block text-muted-foreground">{field.label}</span>
                  <Input
                    type={field.type ?? "text"}
                    value={credentials[field.name] ?? ""}
                    placeholder={field.placeholder}
                    onChange={(event) =>
                      setCredentials((current) => ({ ...current, [field.name]: event.target.value }))
                    }
                  />
                  {definition.name === "jasonos_mcp" && field.name === "api_key" ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const bytes = new Uint8Array(32);
                          crypto.getRandomValues(bytes);
                          const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
                          setCredentials((current) => ({ ...current, api_key: token }));
                          setMcpPassword(token);
                          toast.message("Password created. Copy it, then click Save.");
                        }}
                      >
                        Generate password
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!mcpPassword}
                        onClick={async () => {
                          await navigator.clipboard.writeText(mcpPassword);
                          toast.success("Password copied. Cursor pastes it. Claude asks for it in the browser.");
                        }}
                      >
                        <Copy className="mr-1.5 h-3.5 w-3.5" />
                        Copy password
                      </Button>
                    </div>
                  ) : null}
                  {definition.name === "jasonos_mcp" && mcpPassword ? (
                    <p className="mt-2 break-all rounded-md border bg-background px-2 py-1 font-mono text-[11px] text-foreground">
                      {mcpPassword}
                    </p>
                  ) : null}
                </label>
              )
            ))}
          </div>
          {definition.name === "jasonos_mcp" ? (
            <p className="mt-3 text-xs text-muted-foreground">
              After Save, paste this password into Cursor MCP, or into the Claude
              login page when Cowork asks.
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => save(false)} disabled={isPending}>
              Save
            </Button>
            <Button size="sm" variant="outline" onClick={test} disabled={isPending}>
              Test Connection
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setExpanded(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {definition.configurable ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setExpanded((value) => !value)}
            disabled={!isOn}
          >
            Configure
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={test} disabled={isPending || !isOn}>
          Test Connection
        </Button>
        {definition.disconnectable && connection.status === "connected" && isOn ? (
          <Button size="sm" variant="destructive" onClick={() => save(true)} disabled={isPending}>
            Disconnect
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function SectionHeading({ title, description }: { title: string; description: string }) {
  return (
    <div>
      <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
    </div>
  );
}

function MetricRows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="space-y-2 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function badgeStatus(connection: ServiceConnection): ServiceConnection["status"] {
  if (connection.enabled === false) return "disabled";
  if (connection.health_status === "down" && connection.status === "connected") {
    return "error";
  }
  return connection.status;
}

function StatusBadge({ status }: { status: ServiceConnection["status"] }) {
  const classes = {
    connected: "border-[var(--jos-line)] bg-rung-done",
    not_configured: "border-[var(--jos-line)] bg-rung-2 ",
    error: "border-rung-1 bg-rung-1 ",
    expired: "border-[var(--jos-line)] bg-rung-2 ",
    disabled: "border-[var(--jos-line)] bg-muted text-muted-foreground",
  }[status];
  const label = status === "disabled" ? "off" : status.replace("_", " ");
  return (
    <Badge variant="outline" className={classes}>
      {label}
    </Badge>
  );
}

function labelConnectionType(type: string) {
  switch (type) {
    case "api_key":
      return "Auth: secret / token pasted in Settings (or Vercel env)";
    case "oauth":
      return "Auth: browser sign-in (OAuth)";
    case "env_var":
      return "Auth: Vercel environment variables only";
    case "mcp":
      return "Auth: Cursor MCP connector";
    case "webhook":
      return "Auth: in-app webhook settings";
    default:
      return type
        .split("_")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
  }
}

function ServiceMark({
  definition,
  FallbackIcon,
}: {
  definition: ServiceDefinition;
  FallbackIcon: (typeof CONNECTION_ICONS)[keyof typeof CONNECTION_ICONS];
}) {
  const [failed, setFailed] = useState(false);
  const domain = definition.logoDomain;
  const showLogo = Boolean(domain) && !failed;

  return (
    <div className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-lg border bg-background/60">
      {showLogo && domain ? (
        // Brand favicon for quick scanning; falls back to connection-type icon.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={serviceLogoUrl(domain, 64)}
          alt=""
          width={22}
          height={22}
          className="h-[22px] w-[22px] object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : definition.name === "jasonos_mcp" ? (
        <Logo size={22} />
      ) : (
        <FallbackIcon className="h-4 w-4 text-rung-ink" />
      )}
    </div>
  );
}

function fmtUsd(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(n);
}
