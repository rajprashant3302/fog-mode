/**
 * A station input with suggestions: type a name or code, pick from the list. The field's value is
 * the station code; the input shows "Kanpur Central (CNB)" once one is picked.
 *
 * Search waits for a pause in typing (useDebouncedValue), cancels the previous request, and shows
 * a spinner in the input while it runs. Typing a code exactly (cnb) picks that station once the
 * search confirms it. If search is unavailable, a typed code is accepted as it is.
 *
 * The input is the form's own (its id, label and error stay linked); it sits inside cmdk's
 * Command, so arrow keys, Enter and pointer hover move through the suggestions.
 */
import type { StationSuggestion } from "@fogmode/contracts";
import { Command as CommandPrimitive } from "cmdk";
import { LoaderCircle, MapPin, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { rememberStation, searchStations, stationLabel, useDebouncedValue } from "@/lib/stations";
import { cn } from "@/lib/utils";

const STATION_CODE = /^[A-Z0-9]{1,10}$/;
const NONE: StationSuggestion[] = [];

interface Answer {
  query: string;
  stations: StationSuggestion[];
  failed: boolean;
}

export interface StationFieldProps {
  id: string;
  label: string;
  /** The station code, or "" when none is chosen. */
  value: string;
  onChange: (code: string) => void;
  placeholder?: string;
  error?: string;
  hint?: string;
  className?: string;
}

export function StationField({
  id,
  label,
  value,
  onChange,
  placeholder,
  error,
  hint,
  className,
}: StationFieldProps) {
  const [text, setText] = useState(() => (value ? stationLabel(value) : ""));
  // True while the text is the passenger's own typing, not a picked station's label.
  const [typing, setTyping] = useState(false);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [active, setActive] = useState("");
  // cmdk names the list and its options; the input points at them for screen readers.
  const [aria, setAria] = useState<{ listId?: string; activeId?: string }>({});
  const inputRef = useRef<HTMLInputElement>(null);
  // State, not a ref: the list mounts a render after the popover opens (portal), and the ARIA
  // sync below must run when it does.
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const onChangeRef = useRef(onChange);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
  });
  const statusId = `${id}-status`;

  const query = typing ? text.trim() : "";
  const settled = useDebouncedValue(query);
  const searching = query !== "" && (settled !== query || answer?.query !== query);
  const stations = useMemo(
    () => (answer && answer.query === query ? answer.stations : NONE),
    [answer, query],
  );
  const showList = open && query !== "";

  // A value set from outside (a train removed, the form reset) shows as its label.
  useEffect(() => {
    if (!typing) setText(value ? stationLabel(value) : "");
  }, [value, typing]);

  // Ask the API once typing pauses; a newer query cancels the older request.
  useEffect(() => {
    if (!settled) return;
    const controller = new AbortController();
    searchStations(settled, controller.signal).then(
      (found) => setAnswer({ query: settled, stations: found, failed: false }),
      () => {
        if (!controller.signal.aborted) setAnswer({ query: settled, stations: [], failed: true });
      },
    );
    return () => controller.abort();
  }, [settled]);

  // Highlight the best match whenever the suggestions change.
  useEffect(() => {
    setActive(stations[0]?.code ?? "");
  }, [stations]);

  // A code typed exactly is a choice; with search down, any code-shaped text is.
  useEffect(() => {
    if (!typing || !answer || answer.query !== query) return;
    const code = query.toUpperCase();
    const exact = answer.stations.find((station) => station.code === code);
    const chosen = exact ? exact.code : answer.failed && STATION_CODE.test(code) ? code : "";
    if (chosen && chosen !== value) onChangeRef.current(chosen);
  }, [answer, query, typing, value]);

  // Screen readers follow the highlighted suggestion through aria-activedescendant.
  useEffect(() => {
    if (!list) {
      setAria({});
      return;
    }
    const sync = () =>
      setAria({
        listId: list.id,
        activeId: list.getAttribute("aria-activedescendant") ?? undefined,
      });
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(list, { attributes: true, attributeFilter: ["id", "aria-activedescendant"] });
    return () => observer.disconnect();
  }, [list]);

  const choose = (station: StationSuggestion) => {
    rememberStation(station);
    setTyping(false);
    setOpen(false);
    setText(stationLabel(station.code));
    onChange(station.code);
  };

  const clear = () => {
    setText("");
    setTyping(true);
    setOpen(false);
    onChange("");
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Home and End move the caret, not the highlight; Enter with no list submits the form.
    if (event.key === "Home" || event.key === "End") event.stopPropagation();
    if (event.key === "Enter" && (!open || stations.length === 0)) event.stopPropagation();
    if (event.key === "ArrowDown" && !open && query) {
      event.preventDefault();
      setOpen(true);
    }
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
    }
  };

  const status = searching
    ? "Searching stations…"
    : answer?.failed
      ? "Station search isn't available right now. Type the station code instead."
      : query && answer?.query === query && stations.length === 0
        ? `No station matches "${query}".`
        : "";
  // Names a typo or two from what was typed come after the real matches, under their own heading.
  const exact = stations.filter((station) => !station.closeMatch);
  const close = stations.filter((station) => station.closeMatch);
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const found =
    exact.length === 0 && close.length > 0
      ? `No exact match. Did you mean ${close[0]?.name}? ${plural(close.length, "close spelling")}, use the arrow keys to choose.`
      : `${plural(stations.length, "station")} found. Use the arrow keys to choose.`;
  const describedBy = [error && `${id}-error`, hint && !error && `${id}-hint`, statusId]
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
        <Popover
          open={showList}
          onOpenChange={(next) => {
            setOpen(next);
            // Closed with a code typed exactly: show it as the station's label.
            if (!next && value) setTyping(false);
          }}
          modal={false}
        >
          <PopoverAnchor asChild>
            <div className="relative">
              <MapPin
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                ref={inputRef}
                id={id}
                role="combobox"
                aria-expanded={showList}
                aria-controls={aria.listId}
                aria-autocomplete="list"
                aria-activedescendant={aria.activeId}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="words"
                spellCheck={false}
                enterKeyHint="search"
                placeholder={placeholder}
                value={text}
                className="h-11 truncate pr-10 pl-9 md:h-10"
                onChange={(event) => {
                  setText(event.target.value);
                  setTyping(true);
                  setOpen(event.target.value.trim() !== "");
                  if (value) onChange("");
                }}
                onFocus={(event) => {
                  // A picked station's label is replaced as soon as they type.
                  if (!typing && text) event.currentTarget.select();
                  if (typing && query) setOpen(true);
                }}
                onBlur={() => {
                  // The list closes itself on a press or focus elsewhere (Radix), never here:
                  // on phones a tap on a suggestion can blur the input before the click lands.
                  if (!showList && value) setTyping(false);
                }}
                onKeyDown={onKeyDown}
              />
              <span className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center">
                {searching ? (
                  <LoaderCircle
                    aria-hidden="true"
                    data-testid="station-loader"
                    className="mr-1.5 size-4 animate-spin text-primary"
                  />
                ) : text ? (
                  <button
                    type="button"
                    onClick={clear}
                    aria-label={`Clear ${label.toLowerCase()}`}
                    className="grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                ) : null}
              </span>
            </div>
          </PopoverAnchor>
          <PopoverContent
            align="start"
            sideOffset={6}
            className="w-(--radix-popover-trigger-width) min-w-64 overflow-hidden p-0"
            // Focus stays in the input: the list is driven from the keyboard there.
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (inputRef.current?.parentElement?.contains(event.target as Node)) {
                event.preventDefault();
              }
            }}
            // A press on a suggestion must not blur the input before the click lands.
            onMouseDown={(event) => event.preventDefault()}
          >
            <CommandList
              ref={setList}
              className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height)-1rem))]"
            >
              {exact.length > 0 && (
                <CommandGroup heading={searching ? "Updating…" : "Stations"}>
                  {exact.map((station) => (
                    <StationOption key={station.code} station={station} onSelect={choose} />
                  ))}
                </CommandGroup>
              )}
              {close.length > 0 && (
                <CommandGroup
                  heading={searching && exact.length === 0 ? "Updating…" : "Did you mean"}
                  className={cn(exact.length > 0 && "border-t border-border/60")}
                >
                  {close.map((station) => (
                    <StationOption key={station.code} station={station} onSelect={choose} />
                  ))}
                </CommandGroup>
              )}
              {stations.length === 0 && (
                <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                  {searching && <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />}
                  {status}
                </p>
              )}
            </CommandList>
          </PopoverContent>
        </Popover>
      </CommandPrimitive>
      <p id={statusId} className="sr-only" aria-live="polite">
        {showList && !searching && stations.length > 0 ? found : status}
      </p>
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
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

function StationOption({
  station,
  onSelect,
}: {
  station: StationSuggestion;
  onSelect: (station: StationSuggestion) => void;
}) {
  return (
    <CommandItem
      value={station.code}
      onSelect={() => onSelect(station)}
      className="min-h-11 gap-3 px-2.5 py-2 md:min-h-9"
    >
      <span className="min-w-0 flex-1 leading-snug">{station.name}</span>
      <span className="shrink-0 rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
        {station.code}
      </span>
    </CommandItem>
  );
}
