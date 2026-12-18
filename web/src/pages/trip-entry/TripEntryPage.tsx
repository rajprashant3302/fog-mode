/**
 * Trip entry: both legs, how fast the person moves, and where to send alerts. Owner: Mrinal.
 *
 * The second train starts where the first one ends, so the change station is typed once.
 * Errors from the API name a field (such as "legs[1].travelDate") and are shown next to it.
 */
import type { CreateTripRequest, PersonFactor } from "@fogmode/contracts";
import { type FormEvent, type InputHTMLAttributes, useState } from "react";
import { useNavigate } from "react-router";
import { ApiRequestError, api } from "../../lib/api";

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

const PERSON_FACTORS: { value: PersonFactor; label: string }[] = [
  { value: "light", label: "Travelling light" },
  { value: "luggage", label: "Heavy bags" },
  { value: "elderly", label: "Elderly or slow walker" },
  { value: "wheelchair", label: "Wheelchair (lifts and ramps only)" },
];

const STATION_CODE = /^[A-Z0-9]{1,10}$/;
const TRAIN_NUMBER = /^[0-9A-Za-z _/-]{1,20}$/;
const TELEGRAM_CHAT_ID = /^-?\d+$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
): CreateTripRequest {
  const changeStation = legs[0].toStation.trim();
  return {
    legs: [
      { ...legs[0], coach: legs[0].coach.trim() || null },
      {
        ...legs[1],
        fromStation: changeStation,
        travelDate: legs[1].travelDate || legs[0].travelDate,
        coach: legs[1].coach.trim() || null,
      },
    ],
    changeStation,
    personFactor,
    contact: { email: email.trim() || null, telegramChatId: telegramChatId.trim() || null },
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
  if (!request.contact.email || !EMAIL_SHAPE.test(request.contact.email)) {
    errors["contact.email"] = "Enter your email address for connection alerts";
  }
  if (request.contact.telegramChatId && !TELEGRAM_CHAT_ID.test(request.contact.telegramChatId)) {
    errors["contact.telegramChatId"] = "A Telegram chat ID is a number";
  }
  return errors;
}

export function TripEntryPage() {
  const navigate = useNavigate();
  const [legs, setLegs] = useState<[LegInput, LegInput]>([emptyLeg(), emptyLeg()]);
  const [personFactor, setPersonFactor] = useState<PersonFactor>("light");
  const [email, setEmail] = useState("");
  const [telegramChatId, setTelegramChatId] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const updateLeg = (index: 0 | 1, field: keyof LegInput, value: string) => {
    setLegs((current) => {
      const next: [LegInput, LegInput] = [{ ...current[0] }, { ...current[1] }];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
    setErrors(({ [`legs[${index}].${field}`]: _, ...rest }) => rest);
  };

  const showErrors = (found: Errors) => {
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) document.getElementById(inputId(first))?.focus();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    const request = buildRequest(legs, personFactor, email, telegramChatId);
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

  const changeStation = legs[0].toStation;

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
          <Field
            field="legs[0].trainNumber"
            label="Train number"
            error={errors["legs[0].trainNumber"]}
            inputMode="numeric"
            autoComplete="off"
            value={legs[0].trainNumber}
            onValue={(v) => updateLeg(0, "trainNumber", v)}
          />
          <div className={ui.row}>
            <Field
              field="legs[0].fromStation"
              label="From (station code)"
              error={errors["legs[0].fromStation"]}
              placeholder="NDLS"
              value={legs[0].fromStation}
              onValue={(v) => updateLeg(0, "fromStation", v.toUpperCase())}
            />
            <Field
              field="legs[0].toStation"
              label="Change at (station code)"
              error={errors["legs[0].toStation"]}
              placeholder="CNB"
              value={legs[0].toStation}
              onValue={(v) => updateLeg(0, "toStation", v.toUpperCase())}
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
          <Field
            field="legs[1].trainNumber"
            label="Train number"
            error={errors["legs[1].trainNumber"]}
            inputMode="numeric"
            autoComplete="off"
            value={legs[1].trainNumber}
            onValue={(v) => updateLeg(1, "trainNumber", v)}
          />
          <div className={ui.row}>
            <p className="self-end py-2 text-muted">
              From <strong>{changeStation || "your change station"}</strong>
            </p>
            <Field
              field="legs[1].toStation"
              label="To (station code)"
              error={errors["legs[1].toStation"]}
              placeholder="GKP"
              value={legs[1].toStation}
              onValue={(v) => updateLeg(1, "toStation", v.toUpperCase())}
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
          <Field
            field="contact.email"
            label="Email for alerts"
            type="email"
            required
            autoComplete="email"
            hint="AWS will send a confirmation email that you must accept before alerts arrive."
            error={errors["contact.email"]}
            value={email}
            onValue={setEmail}
          />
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
                onValue={setTelegramChatId}
              />
            </div>
          </details>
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
