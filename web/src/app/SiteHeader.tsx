import { MenuIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Wordmark } from "@/components/Wordmark";

const NAV_LINKS = [
  { to: "/#how", label: "How it works" },
  { to: "/#night", label: "Example night" },
] as const;

/** Sticky, translucent header: wordmark, section links and the main call to action. */
export function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <header className="sticky top-0 z-40 h-(--header-h) border-b border-border/70 bg-background/55 backdrop-blur-md">
      <div className="flex h-full items-center justify-between gap-4 px-5 md:px-[clamp(20px,4vw,56px)]">
        <Link to="/" className="rounded-md hover:text-foreground" aria-label="Fog Mode, home">
          <Wordmark />
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-[clamp(14px,2.4vw,34px)] md:flex">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="rounded-md text-sm font-medium text-foreground transition-colors hover:text-primary"
            >
              {link.label}
            </Link>
          ))}
          <Button asChild className="h-10 rounded-full px-[18px] font-semibold">
            <Link to="/start">Check my connection</Link>
          </Button>
        </nav>

        <div className="flex items-center gap-2 md:hidden">
          <Button
            asChild
            size="sm"
            className="hidden rounded-full px-4 font-semibold sm:inline-flex"
          >
            <Link to="/start">Check my connection</Link>
          </Button>
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open menu" className="size-10">
                <MenuIcon className="size-6" />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-[min(340px,86vw)] gap-0 border-border bg-card">
              <SheetHeader className="border-b border-border px-5 py-5">
                <SheetTitle asChild>
                  <p>
                    <Wordmark />
                  </p>
                </SheetTitle>
                <SheetDescription>Know early when fog puts a connection at risk.</SheetDescription>
              </SheetHeader>
              <nav aria-label="Menu" className="flex flex-col gap-1 p-3">
                {NAV_LINKS.map((link) => (
                  <Link
                    key={link.to}
                    to={link.to}
                    onClick={closeMenu}
                    className="rounded-lg px-3 py-3 text-lg font-medium transition-colors hover:bg-accent hover:text-primary"
                  >
                    {link.label}
                  </Link>
                ))}
              </nav>
              <SheetFooter className="border-t border-border p-5">
                <Button asChild size="lg" className="h-12 rounded-full text-base font-semibold">
                  <Link to="/start" onClick={closeMenu}>
                    Check my connection
                  </Link>
                </Button>
                <p className="text-center text-xs text-muted-foreground">
                  Two to four trains · No account needed
                </p>
              </SheetFooter>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
