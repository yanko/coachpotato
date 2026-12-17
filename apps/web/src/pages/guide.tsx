/**
 * Manual Green Button download guide (SPEC D4: the manual path is always available).
 * Portal labels change; the steps say what to look for rather than quoting exact menus.
 */
import { Link } from "@tanstack/react-router";
import { ExternalLink, Info } from "lucide-react";
import { HYDRO_ONE_DOWNLOAD_URL, HydroOneDownloadButton } from "@/components/hydro-one-download";
import { PageHeader } from "@/components/layout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const STEPS = [
  {
    title: "Sign in to Hydro One",
    body: (
      <>
        Click <b>Download from Hydro One</b> (it opens{" "}
        <a
          className="underline underline-offset-4"
          href={HYDRO_ONE_DOWNLOAD_URL}
          target="_blank"
          rel="noreferrer noopener"
        >
          Hydro One's Green Button page <ExternalLink className="inline size-3" />
        </a>{" "}
        in a new tab) and sign in to <b>myAccount</b> with the account that pays the bill. Coach
        Potato never sees this password.
      </>
    ),
  },
  {
    title: "Find Green Button “Download My Data”",
    body: (
      <>
        Click the <b>Green Button</b> icon under <b>Account Strength</b>. Hydro One offers up to 24
        months of hourly smart-meter data with the bills. Menu names change over time; look for
        “Green Button” or “Download my data”.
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
        description="The meter's own hourly data, downloaded by hand (Green Button)"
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
            <div className="mt-6 flex flex-wrap gap-2">
              <HydroOneDownloadButton variant="default" size="default" />
              <Button asChild variant="outline">
                <Link to="/imports">Go to Imports</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
        <div className="space-y-4">
          <Alert>
            <Info />
            <AlertTitle>Why bother?</AlertTitle>
            <AlertDescription>
              Optional: every figure works with the Efergy data alone (Estimated). The meter turns
              covered months into Billed, checks the clamp's clock and fills clamp gaps.
            </AlertDescription>
          </Alert>
          <Alert>
            <Info />
            <AlertTitle>Automatic download</AlertTitle>
            <AlertDescription>
              Not available yet. This manual route keeps working regardless.
            </AlertDescription>
          </Alert>
        </div>
      </div>
    </>
  );
}
