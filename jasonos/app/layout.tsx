import type { Metadata } from "next";
import { Hanken_Grotesk } from "next/font/google";
import "./globals.css";
import { headers } from "next/headers";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { JasonOsChrome } from "@/components/jasonos/jasonos-chrome";
import { PUBLIC_SURFACE_HEADER } from "@/lib/auth/public-routes";
import { listProjectPages } from "@/lib/dashboard/store";
import { getNetworkingNavCounts } from "@/lib/data/networking-nav-counts";

const hanken = Hanken_Grotesk({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800", "900"],
  variable: "--font-hanken",
  display: "swap",
});

// Sync in the top bar reads every sent Gmail thread. That scan can run
// longer than the default function limit on whichever page is open.
export const maxDuration = 300;

export const metadata: Metadata = {
  title: "JasonOS",
  description:
    "Personal command center — four tracks, one always-on pull-model view.",
  icons: {
    icon: [
      { url: "/logo.svg", type: "image/svg+xml" },
      { url: "/icon.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const headerStore = await headers();
  const publicSurface = headerStore.get(PUBLIC_SURFACE_HEADER) === "1";
  const networkingCounts = publicSurface ? undefined : await getNetworkingNavCounts();
  const projectLinks = publicSurface
    ? undefined
    : (await listProjectPages()).map((page) => ({
        href: `/projects/${page.slug}`,
        label: page.title,
      }));
  return (
    <html
      lang="en"
      className={`${hanken.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body
        className={`min-h-full flex flex-col bg-background text-foreground ${
          publicSurface || headerStore.get("x-jasonos-full-bleed") === "1"
            ? ""
            : "max-[900px]:pr-[72px]"
        }`}
      >
        <TooltipProvider delay={150}>
          <JasonOsChrome networkingCounts={networkingCounts} projectLinks={projectLinks} />
          <main className="flex-1">{children}</main>
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </body>
    </html>
  );
}
