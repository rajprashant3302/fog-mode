/**
 * Trip entry: both legs, how fast the person moves, and where to send alerts. Owner: Mrinal.
 *
 * The second train starts where the first one ends, so the change station is typed once.
 * Errors from the API name a field (such as "legs[1].travelDate") and are shown next to it.
 */
import type { CreateTripRequest, PersonFactor } from "@fogmode/contracts";
import {
  type FormEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useNavigate } from "react-router";
import { ApiRequestError, api } from "../../lib/api";
import {
  findStation,
  findTrain,
  loadStations,
  loadTrains,
  type StationEntry,
  searchStations,
  searchTrains,
  type TrainEntry,
} from "../../lib/railway-directory";

interface LegInput {
  trainNumber: string;
  fromStation: string;
  toStation: string;
  travelDate: string;
  coach: string;
}

type Errors = Record<string, string>;

const emptyLeg = (): LegInput => ({
  trainNumber: "",
  fromStation: "",
  toStation: "",
  travelDate: "",
  coach: "",
});

type ContactLanguage = NonNullable<CreateTripRequest["contact"]["language"]>;

const PERSON_FACTORS: { value: PersonFactor; label: string }[] = [
  { value: "light", label: "Travelling light" },
  { value: "luggage", label: "Heavy bags" },
  { value: "elderly", label: "Elderly or slow walker" },
  { value: "wheelchair", label: "Wheelchair (lifts and ramps only)" },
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

// The change station is typed once, as the first train's destination.
const FIELD_ALIASES: Record<string, string> = {
  changeStation: "legs[0].toStation",
  "legs[1].fromStation": "legs[0].toStation",
};

// Tailwind classes shared by the form's pieces.
const ui = {
  group: "grid gap-3 rounded-lg border border-line bg-surface p-4",
  legend: "px-1 font-semibold",
  label: "grid gap-1 text-[0.9375rem]",
  input:
    "rounded-lg border border-line bg-surface px-3 py-2 text-base outline-brand focus:outline-2 aria-invalid:border-missed",
  row: "grid gap-3 sm:grid-cols-2 sm:items-start",
  note: "text-[0.8125rem]",
};

const inputId = (field: string) => `trip-${field.replace(/[^A-Za-z0-9]+/g, "-")}`;

function buildRequest(
  legs: [LegInput, LegInput],
  personFactor: PersonFactor,
  email: string,
  telegramChatId: string,
  language: ContactLanguage,
  phone: string,
  callConsent: boolean,
): CreateTripRequest {
  const changeStation = legs[0].toStation.trim().toUpperCase();
  return {
    legs: [
      {
        ...legs[0],
        trainNumber: legs[0].trainNumber.trim().toUpperCase(),
        fromStation: legs[0].fromStation.trim().toUpperCase(),
        toStation: changeStation,
        coach: legs[0].coach.trim() || null,
      },
      {
        ...legs[1],
        trainNumber: legs[1].trainNumber.trim().toUpperCase(),
        fromStation: changeStation,
        toStation: legs[1].toStation.trim().toUpperCase(),
        travelDate: legs[1].travelDate || legs[0].travelDate,
        coach: legs[1].coach.trim() || null,
      },
    ],
    changeStation,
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
function check(request: CreateTripRequest): Errors {
  const errors: Errors = {};
  request.legs.forEach((leg, index) => {
    const which = index === 0 ? "first" : "second";
    const field = (name: string) => `legs[${index}].${name}`;
    if (!TRAIN_NUMBER.test(leg.trainNumber.trim())) {
      errors[field("trainNumber")] = `Enter the ${which} train's number`;
    }
    if (index === 0 && !STATION_CODE.test(leg.fromStation)) {
      errors[field("fromStation")] = "Enter a station code, such as NDLS";
    }
    if (!STATION_CODE.test(leg.toStation)) errors[field("toStation")] = "Enter a station code";
    if (!leg.travelDate) errors[field("travelDate")] = "Choose the date you board";
  });
  if (request.legs[0].fromStation && request.legs[0].fromStation === request.changeStation) {
    errors["legs[0].toStation"] = "Where you change must differ from where you start";
  }
  if (request.legs[1].toStation && request.legs[1].toStation === request.changeStation) {
    errors["legs[1].toStation"] = "Your destination must differ from where you change";
  }
  if (request.contact.email && !EMAIL_SHAPE.test(request.contact.email)) {
    errors["contact.email"] = "Enter a valid email address";
  }
  if (request.contact.telegramChatId && !TELEGRAM_CHAT_ID.test(request.contact.telegramChatId)) {
    errors["contact.telegramChatId"] = "A Telegram chat ID is a number";
  }
  if (request.contact.phone && !INDIAN_PHONE.test(request.contact.phone)) {
    errors["contact.phone"] =
      "Enter an Indian mobile number starting with +91 followed by 10 digits";
  }
  if (request.contact.callConsent && !request.contact.phone) {
    errors["contact.phone"] = "Enter your +91 mobile number to receive automated calls";
  }
  if (!request.contact.email && !request.contact.telegramChatId && !request.contact.phone) {
    errors.contact = "Enter at least one contact method: email, mobile number, or Telegram";
  }
  return errors;
}

export function TripEntryPage() {
  const navigate = useNavigate();
  const [legs, setLegs] = useState<[LegInput, LegInput]>([emptyLeg(), emptyLeg()]);
  const [stations, setStations] = useState<StationEntry[]>([]);
  const [trains, setTrains] = useState<TrainEntry[]>([]);
  const [personFactor, setPersonFactor] = useState<PersonFactor>("light");
  const [language, setLanguage] = useState<ContactLanguage>("en");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [callConsent, setCallConsent] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    void loadStations().then((loaded) => {
      if (active) setStations(loaded);
    });
    void loadTrains().then((loaded) => {
      if (active) setTrains(loaded);
    });
    return () => {
      active = false;
    };
  }, []);

  const clearErrors = (...fields: string[]) => {
    setErrors((current) => {
      const next = { ...current };
      for (const field of fields) delete next[field];
      return next;
    });
  };

  const updateLeg = (index: 0 | 1, field: keyof LegInput, value: string) => {
    setLegs((current) => {
      const next: [LegInput, LegInput] = [{ ...current[0] }, { ...current[1] }];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
    clearErrors(`legs[${index}].${field}`);
  };

  const showErrors = (found: Errors) => {
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      const targetId = first === "contact" ? inputId("contact.email") : inputId(first);
      document.getElementById(targetId)?.focus();
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    const request = buildRequest(
      legs,
      personFactor,
      email,
      telegramChatId,
      language,
      phone,
      callConsent,
    );
    const found = check(request);
    if (Object.keys(found).length > 0) return showErrors(found);

    setSubmitting(true);
    try {
      const trip = await api.createTrip(request);
      navigate(`/trips/${trip.tripId}`);
    } catch (caught) {
      if (!(caught instanceof ApiRequestError)) {
        setFormError("Something went wrong. Try again.");
      } else if (caught.field) {
        showErrors({ [FIELD_ALIASES[caught.field] ?? caught.field]: caught.message });
      } else {
        setFormError(caught.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const changeStation = legs[0].toStation.trim().toUpperCase();
  const matchedLeg1Train = useMemo(
    () => findTrain(trains, legs[0].trainNumber),
    [trains, legs[0].trainNumber],
  );
  const matchedLeg2Train = useMemo(
    () => findTrain(trains, legs[1].trainNumber),
    [trains, legs[1].trainNumber],
  );
  const matchedLeg1From = useMemo(
    () => findStation(stations, legs[0].fromStation),
    [stations, legs[0].fromStation],
  );
  const matchedChangeStation = useMemo(
    () => findStation(stations, changeStation),
    [stations, changeStation],
  );
  const matchedLeg2To = useMemo(
    () => findStation(stations, legs[1].toStation),
    [stations, legs[1].toStation],
  );

  const stationItems = (query: string): LookupItem[] =>
    searchStations(stations, query).map((s) => ({
      value: s.code,
      title: `${s.code} — ${s.name}`,
    }));

  const trainItems = (query: string): LookupItem[] =>
    searchTrains(trains, query).map((t) => ({
      value: t.number,
      title: `${t.number} — ${t.name}`,
      subtitle: t.fromCode && t.toCode ? `${t.fromCode} → ${t.toCode}` : undefined,
    }));

  return (
    <section>
      <h1 className="mb-2 text-2xl font-bold">Your journey</h1>
      <p className="mb-4 text-muted">
        Enter both trains. We'll watch them through the night and tell you early if the connection
        is at risk, with the next trains you could take instead.
      </p>

      <form className="grid gap-4" onSubmit={submit} noValidate>
        <fieldset className={ui.group}>
          <legend className={ui.legend}>First train</legend>
          <LookupField
            field="legs[0].trainNumber"
            label="Train number or name"
            placeholder="12001 or Shatabdi"
            hint={
              matchedLeg1Train
                ? `${matchedLeg1Train.name}${matchedLeg1Train.fromCode && matchedLeg1Train.toCode ? ` (${matchedLeg1Train.fromCode} → ${matchedLeg1Train.toCode})` : ""}`
                : "Search by train number or name"
            }
            error={errors["legs[0].trainNumber"]}
            inputMode="text"
            autoComplete="off"
            value={legs[0].trainNumber}
            items={trainItems(legs[0].trainNumber)}
            onValue={(v) => updateLeg(0, "trainNumber", v)}
          />
          <div className={ui.row}>
            <LookupField
              field="legs[0].fromStation"
              label="From (station code or name)"
              error={errors["legs[0].fromStation"]}
              placeholder="NDLS or New Delhi"
              hint={matchedLeg1From?.name}
              value={legs[0].fromStation}
              items={stationItems(legs[0].fromStation)}
              normalizeOnBlur={(v) => v.trim().toUpperCase()}
              onValue={(v) => updateLeg(0, "fromStation", v)}
            />
            <LookupField
              field="legs[0].toStation"
              label="Change at (station code or name)"
              error={errors["legs[0].toStation"]}
              placeholder="CNB or Kanpur"
              hint={matchedChangeStation?.name}
              value={legs[0].toStation}
              items={stationItems(legs[0].toStation)}
              normalizeOnBlur={(v) => v.trim().toUpperCase()}
              onValue={(v) => updateLeg(0, "toStation", v)}
            />
          </div>
          <div className={ui.row}>
            <Field
              field="legs[0].travelDate"
              label="Date you board"
              type="date"
              error={errors["legs[0].travelDate"]}
              value={legs[0].travelDate}
              onValue={(v) => updateLeg(0, "travelDate", v)}
            />
            <Field
              field="legs[0].coach"
              label="Coach (optional)"
              hint="From your ticket, such as B3"
              error={errors["legs[0].coach"]}
              value={legs[0].coach}
              onValue={(v) => updateLeg(0, "coach", v.toUpperCase())}
            />
          </div>
        </fieldset>

        <fieldset className={ui.group}>
          <legend className={ui.legend}>Second train</legend>
          <LookupField
            field="legs[1].trainNumber"
            label="Train number or name"
            placeholder="12301 or Rajdhani"
            hint={
              matchedLeg2Train
                ? `${matchedLeg2Train.name}${matchedLeg2Train.fromCode && matchedLeg2Train.toCode ? ` (${matchedLeg2Train.fromCode} → ${matchedLeg2Train.toCode})` : ""}`
                : "Search by train number or name"
            }
            error={errors["legs[1].trainNumber"]}
            inputMode="text"
            autoComplete="off"
            value={legs[1].trainNumber}
            items={trainItems(legs[1].trainNumber)}
            onValue={(v) => updateLeg(1, "trainNumber", v)}
          />
          <div className={ui.row}>
            <p className="self-end py-2 text-muted">
              From{" "}
              <strong>
                {changeStation
                  ? matchedChangeStation
                    ? `${changeStation} (${matchedChangeStation.name})`
                    : changeStation
                  : "your change station"}
              </strong>
            </p>
            <LookupField
              field="legs[1].toStation"
              label="To (station code or name)"
              error={errors["legs[1].toStation"]}
              placeholder="GKP or Gorakhpur"
              hint={matchedLeg2To?.name}
              value={legs[1].toStation}
              items={stationItems(legs[1].toStation)}
              normalizeOnBlur={(v) => v.trim().toUpperCase()}
              onValue={(v) => updateLeg(1, "toStation", v)}
            />
          </div>
          <div className={ui.row}>
            <Field
              field="legs[1].travelDate"
              label="Date it leaves"
              type="date"
              hint={
                legs[1].travelDate ? undefined : "Same day as the first train unless you change it"
              }
              error={errors["legs[1].travelDate"]}
              value={legs[1].travelDate || legs[0].travelDate}
              onValue={(v) => updateLeg(1, "travelDate", v)}
            />
            <Field
              field="legs[1].coach"
              label="Coach (optional)"
              error={errors["legs[1].coach"]}
              value={legs[1].coach}
              onValue={(v) => updateLeg(1, "coach", v.toUpperCase())}
            />
          </div>
        </fieldset>

        <fieldset className={ui.group}>
          <legend className={ui.legend}>You</legend>
          <label htmlFor={inputId("personFactor")} className={ui.label}>
            How quickly can you change trains?
            <select
              id={inputId("personFactor")}
              className={ui.input}
              value={personFactor}
              onChange={(e) => setPersonFactor(e.target.value as PersonFactor)}
            >
              {PERSON_FACTORS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor={inputId("contact.language")} className={ui.label}>
            Alert language
            <select
              id={inputId("contact.language")}
              className={ui.input}
              aria-invalid={errors["contact.language"] ? true : undefined}
              aria-describedby={
                errors["contact.language"] ? `${inputId("contact.language")}-note` : undefined
              }
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value as ContactLanguage);
                clearErrors("contact.language");
              }}
            >
              {LANGUAGES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {errors["contact.language"] && (
              <span id={`${inputId("contact.language")}-note`} className={`${ui.note} text-missed`}>
                {errors["contact.language"]}
              </span>
            )}
          </label>
          <Field
            field="contact.email"
            label="Email for alerts"
            type="email"
            autoComplete="email"
            hint="AWS will send a confirmation email that you must accept before alerts arrive."
            error={errors["contact.email"]}
            value={email}
            onValue={(v) => {
              setEmail(v);
              clearErrors("contact.email", "contact");
            }}
          />
          <Field
            field="contact.phone"
            label="Mobile number for alerts (optional)"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="+919876543210"
            hint="Enter +91 followed by 10 digits, such as +919876543210."
            error={errors["contact.phone"]}
            value={phone}
            onValue={(v) => {
              setPhone(v);
              clearErrors("contact.phone", "contact");
            }}
          />
          <div className="grid gap-1">
            <label
              htmlFor={inputId("contact.callConsent")}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-canvas p-3 text-[0.9375rem]"
            >
              <input
                id={inputId("contact.callConsent")}
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0 accent-brand"
                aria-invalid={errors["contact.callConsent"] ? true : undefined}
                aria-describedby={`${inputId("contact.callConsent")}-note`}
                checked={callConsent}
                onChange={(e) => {
                  setCallConsent(e.target.checked);
                  clearErrors("contact.callConsent", "contact.phone");
                }}
              />
              <span className="grid gap-0.5">
                <span className="font-medium text-ink">Call me with automated alerts</span>
                <span
                  id={`${inputId("contact.callConsent")}-note`}
                  className={`${ui.note} ${errors["contact.callConsent"] ? "text-missed" : "text-muted"}`}
                >
                  {errors["contact.callConsent"] ??
                    "Only used when your connection is at risk. Without consent, we won't call."}
                </span>
              </span>
            </label>
          </div>
          <details className="rounded-lg border border-line bg-canvas p-3">
            <summary className="cursor-pointer text-sm font-medium text-ink">
              Also get alerts on Telegram (optional)
            </summary>
            <div className="mt-3 space-y-2">
              <p className="text-xs text-muted">
                Open the bot, press Start, and the bot replies with your chat ID.
              </p>
              <Field
                field="contact.telegramChatId"
                label="Telegram chat ID"
                inputMode="numeric"
                error={errors["contact.telegramChatId"]}
                value={telegramChatId}
                onValue={(v) => {
                  setTelegramChatId(v);
                  clearErrors("contact.telegramChatId", "contact");
                }}
              />
            </div>
          </details>
          {errors.contact && (
            <p className={`${ui.note} text-missed`} role="alert">
              {errors.contact}
            </p>
          )}
        </fieldset>

        {formError && (
          <p className="text-missed" role="alert">
            {formError}
          </p>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-brand px-4 py-2 font-semibold text-white hover:bg-brand/90 disabled:cursor-progress disabled:opacity-70"
        >
          {submitting ? "Checking both trains…" : "Watch my connection"}
        </button>
      </form>
    </section>
  );
}

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "onChange"> {
  field: string;
  label: string;
  error?: string;
  hint?: string;
  onValue: (value: string) => void;
}

function Field({ field, label, error, hint, onValue, ...input }: FieldProps) {
  const id = inputId(field);
  const note = error ?? hint;
  return (
    <label htmlFor={id} className={ui.label}>
      {label}
      <input
        {...input}
        id={id}
        className={ui.input}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        onChange={(e) => onValue(e.target.value)}
      />
      {note && (
        <span id={`${id}-note`} className={`${ui.note} ${error ? "text-missed" : "text-muted"}`}>
          {note}
        </span>
      )}
    </label>
  );
}

interface LookupItem {
  value: string;
  title: string;
  subtitle?: string;
}

interface LookupFieldProps extends FieldProps {
  items: LookupItem[];
  normalizeOnBlur?: (value: string) => string;
}

function LookupField({
  field,
  label,
  error,
  hint,
  value,
  items,
  normalizeOnBlur,
  onValue,
  ...input
}: LookupFieldProps) {
  const id = inputId(field);
  const listboxId = `${id}-options`;
  const note = error ?? hint;
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const open = focused && String(value ?? "").trim().length > 0 && items.length > 0;

  const choose = (selected: string) => {
    onValue(selected);
    setFocused(false);
    setActiveIndex(-1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((idx) => (idx + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((idx) => (idx <= 0 ? items.length - 1 : idx - 1));
    } else if (event.key === "Enter" && activeIndex >= 0 && items[activeIndex]) {
      event.preventDefault();
      choose(items[activeIndex].value);
    } else if (event.key === "Escape") {
      setFocused(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div className="relative">
      <label htmlFor={id} className={ui.label}>
        {label}
        <input
          {...input}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={open ? listboxId : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? `${id}-note` : undefined}
          className={ui.input}
          autoComplete="off"
          value={value}
          onFocus={() => {
            setFocused(true);
            setActiveIndex(-1);
          }}
          onBlur={() => {
            setFocused(false);
            setActiveIndex(-1);
            if (normalizeOnBlur && typeof value === "string") {
              const normalized = normalizeOnBlur(value);
              if (normalized !== value) onValue(normalized);
            }
          }}
          onKeyDown={onKeyDown}
          onChange={(e) => {
            setFocused(true);
            setActiveIndex(-1);
            onValue(e.target.value);
          }}
        />
        {note && (
          <span id={`${id}-note`} className={`${ui.note} ${error ? "text-missed" : "text-muted"}`}>
            {note}
          </span>
        )}
      </label>
      {open && (
        <div
          id={listboxId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-line bg-surface shadow-lg"
        >
          {items.map((item, idx) => (
            <button
              key={item.value}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              className={`block w-full cursor-pointer px-3 py-2 text-left text-sm ${
                idx === activeIndex ? "bg-brand text-white" : "text-ink hover:bg-canvas"
              }`}
              onPointerDown={(e) => {
                e.preventDefault();
                choose(item.value);
              }}
            >
              <div className="font-medium">{item.title}</div>
              {item.subtitle && (
                <div className={`text-xs ${idx === activeIndex ? "text-white/80" : "text-muted"}`}>
                  {item.subtitle}
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
