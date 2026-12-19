import { Badge } from "@/components/ui/badge";
import { Wordmark } from "@/components/Wordmark";

const BUILT_ON = ["Amazon EventBridge", "AWS Lambda", "Amazon DynamoDB", "Amazon SNS"] as const;

export function SiteFooter() {
  return (
    <footer className="relative border-t border-border bg-background px-[clamp(20px,6vw,96px)] py-10">
      <div className="mx-auto flex max-w-[1240px] flex-wrap items-start justify-between gap-x-10 gap-y-6 text-sm text-muted-foreground">
        <div className="max-w-xl space-y-2">
          <Wordmark className="text-[22px] md:text-[22px]" />
          <p>
            Built for WeMakeDevs Winter Hacks · Live train data from RailRadar, an independent
            service not affiliated with Indian Railways
          </p>
        </div>
        <ul aria-label="Built on" className="flex flex-wrap items-center gap-2">
          {BUILT_ON.map((service) => (
            <li key={service}>
              <Badge
                variant="outline"
                className="rounded-full border-border px-2.5 py-1 font-mono text-xs font-normal text-muted-foreground"
              >
                {service}
              </Badge>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
