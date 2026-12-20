/**
 * Trip entry: two to four trains, how fast the person moves, and where to send alerts.
 * Owner: Mrinal.
 *
 * Each train starts where the one before it ends, so a change station is typed once, as the
 * earlier train's destination, and the next train picks it up. Errors from the API name a field
 * (such as "legs[2].travelDate") and are shown next to it.
 */
import { type CreateTripRequest, MAX_LEGS, MIN_LEGS, type PersonFactor } from "@fogmode/contracts";
import {
  Accessibility,
  ArrowDown,
  Backpack,
  LogIn,
  Luggage,
  PersonStanding,
  PhoneCall,
  Plus,
  TrainFront,
  TriangleAlert,
  UserCheck,
  X,
} from "lucide-react";
import { type ComponentProps, type FormEvent, type ReactNode, useState } from "react";
import { Link, useNavigate } from "react-router";
import { StationField } from "@/components/StationField";
import { TrainField } from "@/components/TrainField";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiRequestError, api } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { LOOKS } from "@/lib/daypart";
import { useDaypart } from "@/lib/daypart-context";
import { privateTripPath } from "@/lib/owner-key";
import { stationName } from "@/lib/stations";
import { cn } from "@/lib/utils";
import { RouteLine } from "../verdict/parts";

interface LegInput {
  /** Stable across adds and removes, for React keys. */
  key: number;
  trainNumber: string;
  /** Typed for the first train only; every later train starts where the one before ends. */
  fromStation: string;
  toStation: string;
  travelDate: string;
  coach: string;
}

type Errors = Record<string, string>;
type ContactLanguage = NonNullable<CreateTripRequest["contact"]["language"]>;

const ORDINAL = ["first", "second", "third", "fourth"] as const;
/** One example journey, so the placeholders read as a route: NDLS → CNB → BSB → PNBE → HWH. */
const EXAMPLE_ROUTE = ["New Delhi", "Kanpur Central", "Varanasi", "Patna", "Howrah"] as const;
/** Representative train numbers for placeholders along the journey. */
const EXAMPLE_TRAINS = ["12560", "12392", "15002", "12304"] as const;
/** The bot that sends alerts. Any message to it gets the sender's chat ID back. */
const TELEGRAM_BOT = "fogmode_alerts_bot";

const PERSON_FACTORS: { value: PersonFactor; label: string; hint: string; icon: ReactNode }[] = [
  {
    value: "light",
    label: "Travelling light",
    hint: "A bag you can run with",
    icon: <Backpack aria-hidden="true" />,
  },
  {
    value: "luggage",
    label: "Heavy bags",
    hint: "Suitcases, family in tow",
    icon: <Luggage aria-hidden="true" />,
  },
  {
    value: "elderly",
    label: "Slower walker",
    hint: "Elderly, or stairs are hard",
    icon: <PersonStanding aria-hidden="true" />,
  },
  {
    value: "wheelchair",
    label: "Wheelchair",
    hint: "Lifts and ramps only",
    icon: <Accessibility aria-hidden="true" />,
  },
];

const LANGUAGES: { value: ContactLanguage; label: string }[] = [
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
];

const STATION_CODE = /^[A-Z0-9]{1,10}$/;
const TRAIN_NUMBER = /^[0-9A-Za-z _/-]{1,20}$/;
const TELEGRAM_CHAT_ID = /^-?\d+$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INDIAN_PHONE = /^\+91[0-9]{10}$/;

/** Today in India, as YYYY-MM-DD, whatever the device's zone. */
function todayInIndia(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

let nextKey = 0;
const emptyLeg = (travelDate: string): LegInput => ({
  key: nextKey++,
  trainNumber: "",
  fromStation: "",
  toStation: "",
  travelDate,
  coach: "",
});

const fieldId = (field: string) => `trip-${field.replace(/[^A-Za-z0-9]+/g, "-")}`;

/** A later train's start is the earlier train's destination: point errors about it there. */
export function formField(field: string): string {
  const match = /^legs\[(\d+)\]\.fromStation$/.exec(field);
  const index = match ? Number(match[1]) : 0;
  return index > 0 ? `legs[${index - 1}].toStation` : field;
}

export function buildRequest(
  legs: readonly Omit<LegInput, "key">[],
  personFactor: PersonFactor,
  email: string,
  telegramChatId: string,
  language: ContactLanguage,
  phone: string,
  callConsent: boolean,
): CreateTripRequest {
  return {
    legs: legs.map((leg, index) => ({
      trainNumber: leg.trainNumber.trim().toUpperCase(),
      fromStation: (index === 0 ? leg.fromStation : (legs[index - 1]?.toStation ?? ""))
        .trim()
        .toUpperCase(),
      toStation: leg.toStation.trim().toUpperCase(),
      travelDate: leg.travelDate,
      coach: leg.coach.trim().toUpperCase() || null,
    })),
    personFactor,
    contact: {
      email: email.trim() || null,
      telegramChatId: telegramChatId.trim() || null,
      language,
      phone: phone.trim() || null,
      callConsent,
    },
  };
}

/** The checks the browser can do before asking the server. */
export function check(request: CreateTripRequest): Errors {
  const errors: Errors = {};
  const seen = new Set<string>();
  request.legs.forEach((leg, index) => {
    const which = ORDINAL[index] ?? "next";
    const field = (name: string) => `legs[${index}].${name}`;
    if (!TRAIN_NUMBER.test(leg.trainNumber)) {
      errors[field("trainNumber")] = `Enter the ${which} train's number`;
    }
    if (index === 0) {
      if (!STATION_CODE.test(leg.fromStation)) {
        errors[field("fromStation")] =
          "Type the station you start from, then pick it from the list";
      } else {
        seen.add(leg.fromStation);
      }
    }
    if (!STATION_CODE.test(leg.toStation)) {
      errors[field("toStation")] =
        index === request.legs.length - 1
          ? "Type your destination, then pick it from the list"
          : "Type where you change trains, then pick it from the list";
    } else if (leg.toStation === leg.fromStation) {
      errors[field("toStation")] = "A train must end somewhere other than where it starts";
    } else if (seen.has(leg.toStation)) {
      // The journey must not pass the same station twice.
      errors[field("toStation")] = `Your journey already passes ${leg.toStation}`;
    } else {
      seen.add(leg.toStation);
    }
    if (!leg.travelDate) errors[field("travelDate")] = "Choose the date you board";
  });

  const { email, telegramChatId, phone, callConsent } = request.contact;
  if (!email && !telegramChatId && !(phone && callConsent)) {
    errors["contact.email"] = phone
      ? "Allow calls to your mobile, or add an email or Telegram chat ID, so we can warn you"
      : "Enter an email, a mobile number, or a Telegram chat ID so we can warn you";
  }
  if (email && !EMAIL_SHAPE.test(email)) {
    errors["contact.email"] = "Check the email address";
  }
  if (telegramChatId && !TELEGRAM_CHAT_ID.test(telegramChatId)) {
    errors["contact.telegramChatId"] = "A Telegram chat ID is a number";
  }
  if (phone && !INDIAN_PHONE.test(phone)) {
    errors["contact.phone"] =
      "Enter an Indian mobile number starting with +91 followed by 10 digits";
  }
  if (callConsent && !phone) {
    errors["contact.phone"] = "Enter your +91 mobile number to receive automated calls";
  }
  return errors;
}

function Field({
  field,
  label,
  error,
  hint,
  className,
  ...input
}: {
  field: string;
  label: string;
  error?: string;
  hint?: ReactNode;
  className?: string;
} & Omit<ComponentProps<typeof Input>, "id" | "className">) {
  const id = fieldId(field);
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ");
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className="h-11 md:h-10"
        {...input}
      />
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

export function TripEntryPage({ mode = "auto" }: { mode?: "auto" | "guest" }) {
  const navigate = useNavigate();
  const { part } = useDaypart();
  const { user, token, logout } = useAuth();
  const isGuestMode = mode === "guest" || !user;
  const [legs, setLegs] = useState<LegInput[]>(() => {
    const today = todayInIndia();
    return [emptyLeg(today), emptyLeg(today)];
  });
  const [personFactor, setPersonFactor] = useState<PersonFactor>("light");
  const [language, setLanguage] = useState<ContactLanguage>("en");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [callConsent, setCallConsent] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const clearError = (field: string) => setErrors(({ [field]: _dropped, ...rest }) => rest);

  const clearErrors = (...fields: string[]) => {
    setErrors((current) => {
      const next = { ...current };
      for (const field of fields) delete next[field];
      return next;
    });
  };

  const updateLeg = (index: number, field: Exclude<keyof LegInput, "key">, raw: string) => {
    const value =
      field === "fromStation" || field === "toStation" || field === "coach"
        ? raw.toUpperCase().replace(/\s+/g, "")
        : raw;
    setLegs((current) =>
      current.map((leg, i) => {
        if (i === index) return { ...leg, [field]: value };
        // Later trains on the same date follow a date change, unless they were set on their own.
        if (field === "travelDate" && i > index && leg.travelDate === current[index]?.travelDate) {
          return { ...leg, travelDate: value };
        }
        return leg;
      }),
    );
    clearError(`legs[${index}].${field}`);
  };

  const addLeg = () =>
    setLegs((current) =>
      current.length >= MAX_LEGS
        ? current
        : [...current, emptyLeg(current[current.length - 1]?.travelDate ?? todayInIndia())],
    );

  const removeLeg = (index: number) => {
    setLegs((current) => {
      if (current.length <= MIN_LEGS) return current;
      const rest = current.filter((_, i) => i !== index);
      // Without its first train, the journey starts where that train ended.
      const [first] = rest;
      if (index === 0 && first) rest[0] = { ...first, fromStation: current[0]?.toStation ?? "" };
      return rest;
    });
    // Field names are positional, so earlier errors may now point at the wrong train.
    setErrors({});
  };

  const showErrors = (found: Errors) => {
    setErrors(found);
    const first = Object.keys(found)[0];
    const resolved = first === "contact" ? "contact.email" : first;
    const target = resolved ? document.getElementById(fieldId(resolved)) : null;
    // Centre it, so the sticky header never covers the field that needs fixing.
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    const request = isGuestMode
      ? buildRequest(legs, personFactor, email, telegramChatId, language, phone, callConsent)
      : {
          legs: legs.map((leg, index) => ({
            trainNumber: leg.trainNumber.trim().toUpperCase(),
            fromStation: (index === 0 ? leg.fromStation : (legs[index - 1]?.toStation ?? ""))
              .trim()
              .toUpperCase(),
            toStation: leg.toStation.trim().toUpperCase(),
            travelDate: leg.travelDate,
            coach: leg.coach.trim().toUpperCase() || null,
          })),
          personFactor,
          contact: {
            email: user.email,
            telegramChatId: null,
            language: user.language,
            phone: user.phone,
            callConsent,
          },
        };
    const found = check(request);
    if (!isGuestMode && callConsent && !user?.phone) {
      found["contact.callConsent"] =
        "Your account has no +91 mobile number saved for voice calls. Uncheck this or use Guest mode.";
    }
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }
    setSubmitting(true);
    try {
      const payload: CreateTripRequest = isGuestMode
        ? request
        : {
            legs: request.legs,
            personFactor: request.personFactor,
            contact: { callConsent },
          };
      const { trip, ownerKey } = await api.createTrip(payload, isGuestMode ? null : token);
      // The creator's link carries the owner key; the page shows them a view-only link to share.
      navigate(privateTripPath(trip.tripId, ownerKey));
    } catch (caught) {
      if (!(caught instanceof ApiRequestError)) {
        setFormError("Something went wrong. Try again.");
      } else if (caught.status === 401 && !isGuestMode) {
        // The session ran out while the form was open: sign out so the next try works.
        logout();
        setFormError("Your session has expired. Sign in again, or continue as a guest.");
      } else if (caught.field) {
        showErrors({ [formField(caught.field)]: caught.message });
      } else {
        setFormError(caught.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const lastIndex = legs.length - 1;
  const stations = [
    legs[0]?.fromStation || "FROM",
    ...legs.map((leg, i) => leg.toStation || (i === lastIndex ? "TO" : `CHANGE ${i + 1}`)),
  ];
  const changes = legs.length - 1;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-12">
      <header className="mb-8 max-w-2xl space-y-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          {isGuestMode ? "Check my connection · Guest mode" : "Check my connection"}
        </p>
        <h1 className="font-display text-4xl leading-none font-bold tracking-wide uppercase sm:text-5xl">
          Your journey {LOOKS[part].when}
        </h1>
        <p className="text-base text-muted-foreground sm:text-lg">
          Two, three or four trains. Tell us each one, and we'll watch every change for you and warn
          you early if one is at risk.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1 text-sm text-muted-foreground">
          {!isGuestMode && user ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <UserCheck aria-hidden="true" className="size-4 text-primary" />
                Signed in as {user.name}
              </span>
              <Link to="/guest" className="underline underline-offset-4 hover:text-primary">
                Use Guest mode on separate page
              </Link>
            </>
          ) : (
            <>
              <span>
                {mode === "guest"
                  ? "Separate Guest mode page — no login required."
                  : "Starting in Guest mode — no account needed."}
              </span>
              <Link
                to="/auth"
                className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4"
              >
                <LogIn aria-hidden="true" className="size-3.5" />
                {user ? "Use signed-in profile" : "Log in / Sign up"}
              </Link>
            </>
          )}
        </div>
      </header>

      <form
        noValidate
        onSubmit={submit}
        className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start"
      >
        <div className="min-w-0 space-y-8">
          {formError && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>We couldn't start watching this journey</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}

          <fieldset className="min-w-0 space-y-3">
            <legend className="mb-3 text-lg font-semibold">Your trains</legend>
            {legs.map((leg, index) => {
              const field = (name: Exclude<keyof LegInput, "key">) => `legs[${index}].${name}`;
              const from = index === 0 ? leg.fromStation : legs[index - 1]?.toStation;
              const isLast = index === lastIndex;
              return (
                <div key={leg.key} className="space-y-3">
                  <Card className="gap-4 p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="flex flex-wrap items-center gap-2 font-semibold">
                        <span className="grid size-8 place-items-center rounded-full bg-primary/15 text-primary">
                          <TrainFront aria-hidden="true" className="size-4" />
                        </span>
                        Train {index + 1}
                        {index > 0 && from && (
                          <span
                            className={cn(
                              "text-sm font-normal text-muted-foreground",
                              !stationName(from) && "font-mono",
                            )}
                          >
                            from {stationName(from) ?? from}
                          </span>
                        )}
                      </h2>
                      {legs.length > MIN_LEGS && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => removeLeg(index)}
                          aria-label={`Remove train ${index + 1}`}
                        >
                          <X />
                        </Button>
                      )}
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <TrainField
                        id={fieldId(field("trainNumber"))}
                        label="Train number or name"
                        placeholder={`e.g. ${EXAMPLE_TRAINS[index] ?? "12301"} or Rajdhani`}
                        hint="Search by train number or name."
                        value={leg.trainNumber}
                        error={errors[field("trainNumber")]}
                        onChange={(number) => updateLeg(index, "trainNumber", number)}
                      />
                      <Field
                        field={field("travelDate")}
                        label="Date you board"
                        type="date"
                        value={leg.travelDate}
                        error={errors[field("travelDate")]}
                        onChange={(e) => updateLeg(index, "travelDate", e.target.value)}
                      />
                      {index === 0 && (
                        <StationField
                          id={fieldId(field("fromStation"))}
                          label="From station"
                          placeholder={`e.g. ${EXAMPLE_ROUTE[0]}`}
                          value={leg.fromStation}
                          error={errors[field("fromStation")]}
                          onChange={(code) => updateLeg(index, "fromStation", code)}
                        />
                      )}
                      <StationField
                        id={fieldId(field("toStation"))}
                        label={isLast ? "Your destination" : "Where you change trains"}
                        placeholder={`e.g. ${EXAMPLE_ROUTE[index + 1]}`}
                        value={leg.toStation}
                        error={errors[field("toStation")]}
                        onChange={(code) => updateLeg(index, "toStation", code)}
                      />
                      <Field
                        field={field("coach")}
                        label="Coach (optional)"
                        placeholder="B3"
                        hint="From your ticket. Helps us time the walk."
                        autoCapitalize="characters"
                        autoComplete="off"
                        maxLength={6}
                        value={leg.coach}
                        error={errors[field("coach")]}
                        onChange={(e) => updateLeg(index, "coach", e.target.value)}
                      />
                    </div>
                  </Card>
                  {!isLast && (
                    <p className="flex items-center gap-2 pl-4 text-sm text-muted-foreground">
                      <ArrowDown aria-hidden="true" className="size-4 text-primary" />
                      Change at{" "}
                      <span className="font-semibold text-primary">
                        {leg.toStation ? (stationName(leg.toStation) ?? leg.toStation) : "…"}
                      </span>
                      {leg.toStation && stationName(leg.toStation) && (
                        <span className="font-mono text-xs">{leg.toStation}</span>
                      )}
                    </p>
                  )}
                </div>
              );
            })}
            {legs.length < MAX_LEGS ? (
              <Button type="button" variant="outline" onClick={addLeg} className="w-full sm:w-auto">
                <Plus aria-hidden="true" /> Add another train
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Up to four trains per journey.</p>
            )}
          </fieldset>

          <fieldset className="min-w-0">
            <legend className="mb-3 text-lg font-semibold">
              How quickly can you change trains?
            </legend>
            <RadioGroup
              value={personFactor}
              onValueChange={(value) => setPersonFactor(value as PersonFactor)}
              className="grid gap-3 sm:grid-cols-2"
            >
              {PERSON_FACTORS.map((option) => (
                <Label
                  key={option.value}
                  htmlFor={`pf-${option.value}`}
                  className="flex cursor-pointer items-center gap-3 rounded-xl border bg-card p-4 font-normal transition-colors hover:bg-accent has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/10"
                >
                  <RadioGroupItem id={`pf-${option.value}`} value={option.value} />
                  <span className="text-primary [&_svg]:size-5">{option.icon}</span>
                  <span className="grid gap-0.5">
                    <span className="font-medium">{option.label}</span>
                    <span className="text-xs text-muted-foreground">{option.hint}</span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
          </fieldset>

          {!isGuestMode && user ? (
            <Card className="gap-4 p-4 sm:p-5">
              <div>
                <h2 className="text-lg font-semibold">Alerts using your saved profile</h2>
                <p className="text-sm text-muted-foreground">
                  We'll alert {user.name} at{" "}
                  <span className="font-medium text-foreground">{user.email}</span>
                  {user.phone && callConsent ? (
                    <>
                      {" "}
                      and call <span className="font-mono text-foreground">{user.phone}</span>
                    </>
                  ) : null}{" "}
                  in {user.language === "hi" ? "Hindi" : "English"}.
                </p>
              </div>

              <Label
                htmlFor={fieldId("contact.callConsent")}
                className="flex cursor-pointer items-start gap-3 rounded-xl border bg-background/40 p-3.5 font-normal transition-colors hover:bg-accent/50"
              >
                <input
                  id={fieldId("contact.callConsent")}
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-primary"
                  aria-invalid={errors["contact.callConsent"] ? true : undefined}
                  aria-describedby={`${fieldId("contact.callConsent")}-hint`}
                  checked={callConsent}
                  onChange={(e) => {
                    setCallConsent(e.target.checked);
                    clearErrors("contact.callConsent");
                  }}
                />
                <span className="grid gap-0.5">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <PhoneCall aria-hidden="true" className="size-4 text-primary" />
                    Receive automated phone alert when connection is in danger
                  </span>
                  <span
                    id={`${fieldId("contact.callConsent")}-hint`}
                    className={cn(
                      "text-xs",
                      errors["contact.callConsent"]
                        ? "font-medium text-destructive"
                        : "text-muted-foreground",
                    )}
                  >
                    {errors["contact.callConsent"] ??
                      (user.phone
                        ? `Calls ${user.phone} in ${user.language === "hi" ? "Hindi" : "English"} only when at risk or likely missed.`
                        : "No +91 phone number is stored on your account.")}
                  </span>
                </span>
              </Label>
            </Card>
          ) : (
            <Card className="gap-4 p-4 sm:p-5">
              <div>
                <h2 className="text-lg font-semibold">Where should we warn you?</h2>
                <p className="text-sm text-muted-foreground">
                  Email, mobile number, or Telegram. At most four alerts per journey, only when
                  something changes.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid min-w-0 content-start gap-1.5">
                  <Label htmlFor={fieldId("contact.language")}>Alert language</Label>
                  <Select
                    value={language}
                    onValueChange={(value) => {
                      setLanguage(value as ContactLanguage);
                      clearError("contact.language");
                    }}
                  >
                    <SelectTrigger
                      id={fieldId("contact.language")}
                      aria-invalid={errors["contact.language"] ? true : undefined}
                      className="h-11 w-full md:h-10"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LANGUAGES.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {errors["contact.language"] && (
                    <p className="text-xs font-medium text-destructive">
                      {errors["contact.language"]}
                    </p>
                  )}
                </div>
                <Field
                  field="contact.phone"
                  label="Mobile number (optional)"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+919876543210"
                  hint="Enter +91 followed by 10 digits, such as +919876543210."
                  value={phone}
                  error={errors["contact.phone"]}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    clearErrors("contact.phone", "contact.email", "contact");
                  }}
                />
                <Field
                  field="contact.email"
                  label="Email (optional)"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  hint="AWS sends a one-time confirmation link first."
                  value={email}
                  error={errors["contact.email"]}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    clearErrors("contact.email", "contact");
                  }}
                />
                <Field
                  field="contact.telegramChatId"
                  label="Telegram chat ID (optional)"
                  inputMode="numeric"
                  placeholder="123456789"
                  hint={
                    <>
                      Message{" "}
                      <a
                        href={`https://t.me/${TELEGRAM_BOT}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-primary underline underline-offset-2"
                      >
                        @{TELEGRAM_BOT}
                      </a>{" "}
                      on Telegram; it replies with your ID.
                    </>
                  }
                  value={telegramChatId}
                  error={errors["contact.telegramChatId"]}
                  onChange={(e) => {
                    setTelegramChatId(e.target.value);
                    clearErrors("contact.telegramChatId", "contact.email", "contact");
                  }}
                />
              </div>

              <Label
                htmlFor={fieldId("contact.callConsent")}
                className="flex cursor-pointer items-start gap-3 rounded-xl border bg-background/40 p-3.5 font-normal transition-colors hover:bg-accent/50"
              >
                <input
                  id={fieldId("contact.callConsent")}
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-primary"
                  aria-invalid={errors["contact.callConsent"] ? true : undefined}
                  aria-describedby={`${fieldId("contact.callConsent")}-hint`}
                  checked={callConsent}
                  onChange={(e) => {
                    setCallConsent(e.target.checked);
                    clearErrors("contact.callConsent", "contact.phone");
                  }}
                />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">Call me with automated alerts</span>
                  <span
                    id={`${fieldId("contact.callConsent")}-hint`}
                    className={cn(
                      "text-xs",
                      errors["contact.callConsent"]
                        ? "font-medium text-destructive"
                        : "text-muted-foreground",
                    )}
                  >
                    {errors["contact.callConsent"] ??
                      "Only used when your connection is at risk. Without consent, we won't call."}
                  </span>
                </span>
              </Label>
            </Card>
          )}

          <Button
            type="submit"
            size="lg"
            disabled={submitting}
            className="h-12 w-full text-base sm:w-auto sm:px-8"
          >
            {submitting ? "Checking your trains…" : "Start watching my journey"}
          </Button>
        </div>

        <aside className="order-first min-w-0 lg:sticky lg:top-[calc(var(--header-h)+1.5rem)] lg:order-none">
          <Card>
            <CardHeader>
              <CardDescription className="text-xs font-semibold tracking-[0.18em] uppercase">
                Your route
              </CardDescription>
              <CardTitle>
                <RouteLine stations={stations} />
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>
                {legs.length} trains · {changes} {changes === 1 ? "change" : "changes"}
              </p>
              <p>
                We follow each train's live running and simulate thousands of foggy nights to judge
                every change.
              </p>
            </CardContent>
          </Card>
        </aside>
      </form>
    </div>
  );
}
