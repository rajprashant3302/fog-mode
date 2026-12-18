/**
 * Trip entry: both legs, the change station, how fast the person moves, and where to send alerts.
 * Owner: Mrinal.
 */
import type { CreateTripLeg, CreateTripRequest, PersonFactor } from "@fogmode/contracts";
import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { ApiRequestError, api } from "../../lib/api";

const emptyLeg = (): CreateTripLeg => ({
  trainNumber: "",
  fromStation: "",
  toStation: "",
  travelDate: "",
  coach: null,
});

const PERSON_FACTORS: { value: PersonFactor; label: string }[] = [
  { value: "light", label: "Travelling light" },
  { value: "luggage", label: "Heavy bags" },
  { value: "elderly", label: "Elderly or slow walker" },
  { value: "wheelchair", label: "Wheelchair (lifts and ramps only)" },
];

export function TripEntryPage() {
  const navigate = useNavigate();
  const [legs, setLegs] = useState<[CreateTripLeg, CreateTripLeg]>([emptyLeg(), emptyLeg()]);
  const [personFactor, setPersonFactor] = useState<PersonFactor>("light");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const updateLeg = (index: 0 | 1, field: keyof CreateTripLeg, value: string) => {
    setLegs((current) => {
      const next: [CreateTripLeg, CreateTripLeg] = [{ ...current[0] }, { ...current[1] }];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    const request: CreateTripRequest = {
      legs,
      // The change station is where leg 1 ends and leg 2 begins.
      changeStation: legs[0].toStation,
      personFactor,
      contact: { email: email || null, telegramChatId: null },
    };
    try {
      const trip = await api.createTrip(request);
      navigate(`/trips/${trip.tripId}`);
    } catch (caught) {
      // TODO(mrinal): map TRAIN_NOT_FOUND, TRAIN_NOT_RUNNING and STATION_NOT_ON_ROUTE to the field.
      setError(caught instanceof ApiRequestError ? caught.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section>
      <h1>Your journey</h1>
      <form className="form" onSubmit={submit}>
        {([0, 1] as const).map((index) => (
          <fieldset key={index} className="form__group">
            <legend>{index === 0 ? "First train" : "Second train"}</legend>
            <label>
              Train number
              <input
                required
                inputMode="numeric"
                value={legs[index].trainNumber}
                onChange={(e) => updateLeg(index, "trainNumber", e.target.value)}
              />
            </label>
            <label>
              From (station code)
              <input
                required
                value={legs[index].fromStation}
                onChange={(e) => updateLeg(index, "fromStation", e.target.value.toUpperCase())}
              />
            </label>
            <label>
              To (station code)
              <input
                required
                value={legs[index].toStation}
                onChange={(e) => updateLeg(index, "toStation", e.target.value.toUpperCase())}
              />
            </label>
            <label>
              Travel date
              <input
                required
                type="date"
                value={legs[index].travelDate}
                onChange={(e) => updateLeg(index, "travelDate", e.target.value)}
              />
            </label>
            <label>
              Coach (optional)
              <input
                placeholder="B3"
                value={legs[index].coach ?? ""}
                onChange={(e) => updateLeg(index, "coach", e.target.value.toUpperCase())}
              />
            </label>
          </fieldset>
        ))}

        <fieldset className="form__group">
          <legend>You</legend>
          <label>
            How quickly can you change trains?
            <select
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
          <label>
            Email for alerts
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        </fieldset>

        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={submitting}>
          {submitting ? "Checking both trains…" : "Watch my connection"}
        </button>
      </form>
    </section>
  );
}
