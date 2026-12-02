"use client";

import { useState } from "react";
import { LayoutTemplate, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { EmailTemplatesClient } from "@/components/jasonos/email-templates/email-templates-client";
import { EmailBuilderClient } from "@/components/jasonos/email/email-builder-client";

type Section = "templates" | "builder";

const SECTIONS: {
  id: Section;
  label: string;
  icon: React.ReactNode;
  blurb: string;
}[] = [
  {
    id: "templates",
    label: "Templates",
    icon: <LayoutTemplate className="h-4 w-4" />,
    blurb:
      "Pick a template and a contact. Drafts pull that contact's JasonOS relationship brief and history — not just the blanks.",
  },
  {
    id: "builder",
    label: "Email Builder",
    icon: <Wand2 className="h-4 w-4" />,
    blurb:
      "Pick goals and private briefing. Drafts pull the same JasonOS relationship brief / email / meeting history the contact card uses.",
  },
];

export function EmailClient() {
  const [section, setSection] = useState<Section>("builder");
  const active = SECTIONS.find((s) => s.id === section)!;

  return (
    <div className="space-y-5">
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-domain-email">
        Email
      </p>
      <div className="inline-flex items-center gap-1 rounded-lg border bg-card p-1">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSection(s.id)}
            aria-pressed={section === s.id}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              section === s.id
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {s.icon}
            {s.label}
          </button>
        ))}
      </div>

      <p className="text-sm text-muted-foreground">{active.blurb}</p>

      {section === "templates" ? <EmailTemplatesClient /> : <EmailBuilderClient />}
    </div>
  );
}
