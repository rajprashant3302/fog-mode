/**
 * A train input with open-source directory suggestions (datameet/railways): type a train
 * number or name (e.g. "12301" or "Rajdhani"), and pick from the list or keep typing a number.
 */
import { Command as CommandPrimitive } from "cmdk";
import { TrainFront, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { findTrain, loadTrains, searchTrains, type TrainEntry } from "@/lib/railway-directory";
import { cn } from "@/lib/utils";

export interface TrainFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (trainNumber: string) => void;
  placeholder?: string;
  error?: string;
  hint?: string;
  className?: string;
}

export function TrainField({
  id,
  label,
  value,
  onChange,
  placeholder,
  error,
  hint,
  className,
}: TrainFieldProps) {
  const [trains, setTrains] = useState<TrainEntry[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let mounted = true;
    // Without the directory the field still takes a typed train number.
    loadTrains().then(
      (loaded) => {
        if (mounted) setTrains(loaded);
      },
      () => {},
    );
    return () => {
      mounted = false;
    };
  }, []);

  const query = value.trim();
  const suggestions = useMemo(() => searchTrains(trains, query, 8), [trains, query]);
  const matched = useMemo(() => findTrain(trains, query), [trains, query]);
  const showList = open && query !== "" && suggestions.length > 0;

  const choose = (train: TrainEntry) => {
    onChange(train.number);
    setOpen(false);
  };

  const clear = () => {
    onChange("");
    setOpen(false);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Home and End move the caret, not the highlight; Enter with no list submits the form.
    if (event.key === "Home" || event.key === "End") event.stopPropagation();
    if (event.key === "Enter" && !showList) event.stopPropagation();
    if (event.key === "ArrowDown" && !open && query && suggestions.length > 0) {
      event.preventDefault();
      setOpen(true);
    }
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
    }
  };

  const resolvedHint =
    matched && !error
      ? `${matched.name}${matched.fromCode && matched.toCode ? ` (${matched.fromCode} → ${matched.toCode})` : ""}`
      : hint;
  const describedBy = [error && `${id}-error`, resolvedHint && !error && `${id}-hint`]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      <CommandPrimitive
        shouldFilter={false}
        vimBindings={false}
        loop
        value={active}
        onValueChange={setActive}
        label={label}
        className="relative"
      >
        <Popover open={showList} onOpenChange={setOpen} modal={false}>
          <PopoverAnchor asChild>
            <div className="relative">
              <TrainFront
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                ref={inputRef}
                id={id}
                role="combobox"
                aria-expanded={showList}
                aria-autocomplete="list"
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy || undefined}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                inputMode="text"
                placeholder={placeholder}
                value={value}
                className="h-11 truncate pr-10 pl-9 md:h-10"
                onChange={(event) => {
                  const next = event.target.value;
                  onChange(next);
                  setOpen(next.trim() !== "");
                }}
                onFocus={() => {
                  if (query && suggestions.length > 0 && !matched) setOpen(true);
                }}
                onKeyDown={onKeyDown}
              />
              {value ? (
                <span className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center">
                  <button
                    type="button"
                    onClick={clear}
                    aria-label={`Clear ${label.toLowerCase()}`}
                    className="grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </span>
              ) : null}
            </div>
          </PopoverAnchor>
          <PopoverContent
            align="start"
            sideOffset={6}
            className="w-(--radix-popover-trigger-width) min-w-64 overflow-hidden p-0"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (inputRef.current?.parentElement?.contains(event.target as Node)) {
                event.preventDefault();
              }
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <CommandList className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height)-1rem))]">
              <CommandGroup heading="Trains">
                {suggestions.map((train) => (
                  <CommandItem
                    key={train.number}
                    value={train.number}
                    onSelect={() => choose(train)}
                    className="min-h-11 gap-3 px-2.5 py-2 md:min-h-9"
                  >
                    <div className="min-w-0 flex-1 leading-snug">
                      <div className="truncate">{train.name}</div>
                      {train.fromCode && train.toCode && (
                        <div className="text-xs text-muted-foreground">
                          {train.fromCode} → {train.toCode}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      {train.number}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </PopoverContent>
        </Popover>
      </CommandPrimitive>
      {resolvedHint && !error && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {resolvedHint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
