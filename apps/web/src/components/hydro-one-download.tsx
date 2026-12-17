/** EFC-12: the way to Hydro One's Green Button download, with the three steps. */
import { ExternalLink } from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const HYDRO_ONE_DOWNLOAD_URL =
  "https://www.hydroone.com/myaccount/green-button-download-my-data";

export function HydroOneDownloadButton({
  size = "sm",
  variant = "outline",
}: {
  size?: "sm" | "default";
  variant?: "outline" | "default" | "secondary";
}) {
  return (
    <Button asChild size={size} variant={variant}>
      <a
        href={HYDRO_ONE_DOWNLOAD_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="hydro-one-download"
      >
        Download from Hydro One <ExternalLink />
      </a>
    </Button>
  );
}

/** The button and three short steps. `where` names the drop target on this page. */
export function HydroOneDownload({
  where = "here",
  className,
}: {
  where?: string;
  className?: string;
}) {
  return (
    <div className={cn("space-y-2 text-sm", className)}>
      <div className="flex items-center gap-1">
        <HydroOneDownloadButton />
        <InfoTip term="hydroOneDownload" />
      </div>
      <ol className="text-muted-foreground list-decimal space-y-0.5 pl-5">
        <li>Sign in to your Hydro One account (it opens in a new tab).</li>
        <li>Click the Green Button icon under Account Strength.</li>
        <li>Download up to 24 months, then drop the XML {where} or into the inbox share.</li>
      </ol>
    </div>
  );
}
