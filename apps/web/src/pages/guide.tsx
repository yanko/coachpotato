/**
 * Manual Green Button download guide (SPEC D4: the manual path is always available).
 * Portal labels change; the steps say what to look for rather than quoting exact menus.
 */
import { Link } from "@tanstack/react-router";
import { ExternalLink, Info } from "lucide-react";
import { PageHeader } from "@/components/layout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const STEPS = [
  {
    title: "Sign in to Hydro One",
    body: (
      <>
        Open{" "}
        <a
          className="underline underline-offset-4"
          href="https://www.hydroone.com/login"
          target="_blank"
          rel="noreferrer noopener"
        >
          hydroone.com <ExternalLink className="inline size-3" />
        </a>{" "}
        and sign in to <b>myAccount</b> with the account that pays the coach house's bill. Coach
        Potato never sees this password.
      </>
    ),
  },
  {
    title: "Find Green Button “Download My Data”",
    body: (
      <>
        It's in the usage section of myAccount. Hydro One offers up to 24 months of hourly
        smart-meter data. Menu names change over time; look for “Green Button” or “Download my
        data”.
      </>
    ),
  },
  {
    title: "Choose hourly data as XML",
    body: (
      <>
        Pick the meter (contract), the date range you want (overlapping a previous download is fine:
        duplicates are recognised), hourly intervals, and the XML (ESPI) format. Download the file.
      </>
    ),
  },
  {
    title: "Bring it into Coach Potato",
    body: (
      <>
        Either drop the XML on the{" "}
        <Link to="/imports" className="underline underline-offset-4">
          Imports
        </Link>{" "}
        page and review the dry run, or copy it into the inbox folder (
        <code className="bg-muted rounded px-1">/inbox</code> on Unraid), where it's imported
        automatically.
      </>
    ),
  },
];

export function GuidePage() {
  return (
    <>
      <PageHeader
        title="Download data from Hydro One"
        description="Hydro One has no public API for homes. The Green Button download is the manual, always-available way to get the meter's own hourly data."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Steps</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-5">
              {STEPS.map((s, i) => (
                <li key={s.title} className="flex gap-4">
                  <span className="bg-primary text-primary-foreground grid size-7 shrink-0 place-items-center rounded-full text-sm font-semibold">
                    {i + 1}
                  </span>
                  <div>
                    <h3 className="font-medium">{s.title}</h3>
                    <p className="text-muted-foreground mt-1 text-sm">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <Button asChild className="mt-6">
              <Link to="/imports">Go to Imports</Link>
            </Button>
          </CardContent>
        </Card>
        <div className="space-y-4">
          <Alert>
            <Info />
            <AlertTitle>Why bother?</AlertTitle>
            <AlertDescription>
              The meter is billing-grade. Later versions use it to check the Efergy clamp's
              calibration and its clock (standard time vs daylight time), and to fill gaps.
            </AlertDescription>
          </Alert>
          <Alert>
            <Info />
            <AlertTitle>Automatic download</AlertTitle>
            <AlertDescription>
              An optional automatic sync is planned behind a feature flag (Phase 7). This manual
              route keeps working regardless.
            </AlertDescription>
          </Alert>
        </div>
      </div>
    </>
  );
}
