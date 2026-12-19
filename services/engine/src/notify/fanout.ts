/**
 * Concurrent notification fan-out across email, Telegram, and voice call.
 *
 * Uses `Promise.allSettled` so all active channels run at the same time without waiting for
 * any reply, and a failure in one channel never blocks or crashes the others.
 */
import type { AlertState, ConnectionRiskChanged, Trip } from "@fogmode/contracts";
import { renderCallText, renderMessage } from "../alerts/messages";
import { logger } from "../lib/observability";
import type { VoiceCallRecord, VoiceCallsStore } from "../storage/voice-calls";
import type { UserAlerts } from "./sns";
import type { CallProvider, PlaceCallResult } from "./voice";

export const MAX_CALLS_PER_TRIP = 2;

export type MessageChannelResult =
  | { status: "sent"; messageId?: string }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string };

export interface FanOutResult {
  email: MessageChannelResult;
  telegram: MessageChannelResult;
  call: PlaceCallResult;
}

export interface FanOutInput {
  trip: Trip;
  change: ConnectionRiskChanged;
  alerts: Pick<UserAlerts, "publish">;
  callProvider?: CallProvider;
  voiceCalls?: Pick<VoiceCallsStore, "listCallsForTrip">;
  stage?: string;
  allowedNumbers?: readonly string[];
}

export function alertCallKey(change: ConnectionRiskChanged): string {
  return `${change.now}:${change.state}:${change.recommendedTrain ?? "none"}`;
}

/** How bad each open state is; final states and "no verdict yet" count as calm. */
const SEVERITY: Partial<Record<AlertState, number>> = {
  ON_TRACK: 0,
  WATCH: 1,
  AT_RISK: 2,
  LIKELY_MISSED: 3,
};

/**
 * A call wakes the passenger and a trip gets only MAX_CALLS_PER_TRIP, so ring only on bad news:
 * the connection got worse and is now at risk, or the plan B changed while it is at risk.
 * Improvements and WATCH go by message, as alerts/policy.ts pushes them.
 */
export function shouldPlaceVoiceCall(change: ConnectionRiskChanged): boolean {
  if (change.state !== "AT_RISK" && change.state !== "LIKELY_MISSED") return false;
  const before = change.previousState === null ? 0 : (SEVERITY[change.previousState] ?? 0);
  if ((SEVERITY[change.state] ?? 0) > before) return true;
  return (
    change.previousState !== null && change.previousRecommendedTrain !== change.recommendedTrain
  );
}

/**
 * Calls go only to listed numbers: anyone can type a number into a trip, and nothing proves it
 * is theirs. In prod, "*" opens calls to every number, as an explicit choice.
 */
function isPhoneAllowed(
  phone: string,
  stage: string | undefined,
  allowedNumbers: readonly string[] | undefined,
): boolean {
  const list = allowedNumbers ?? [];
  if (stage === "prod" && list.includes("*")) return true;
  return list.includes(phone);
}

function hasAlreadyRang(record: VoiceCallRecord): boolean {
  return (
    record.status === "initiated" ||
    record.status === "answered" ||
    record.status === "not_answered" ||
    record.lastEventType === "VOICE_RINGING"
  );
}

async function publishMessageChannel(
  channel: "email" | "telegram",
  trip: Trip,
  subject: string,
  text: string,
  alerts: Pick<UserAlerts, "publish">,
): Promise<MessageChannelResult> {
  if (channel === "email" && !trip.contact.email) {
    return { status: "skipped", reason: "no_email" };
  }
  if (channel === "telegram" && !trip.contact.telegramChatId) {
    return { status: "skipped", reason: "no_telegram" };
  }
  const messageId = await alerts.publish({
    tripId: trip.tripId,
    channel,
    subject,
    text,
    ...(channel === "email" && trip.contact.email ? { email: trip.contact.email } : {}),
    ...(channel === "telegram" && trip.contact.telegramChatId
      ? { telegramChatId: trip.contact.telegramChatId }
      : {}),
  });
  return { status: "sent", messageId };
}

async function placeGuardedVoiceCall(input: FanOutInput): Promise<PlaceCallResult> {
  const { trip, change, callProvider, voiceCalls, stage, allowedNumbers } = input;
  const alertKey = alertCallKey(change);
  const phone = trip.contact.phone?.trim() || null;

  if (!phone) {
    logger.info("Voice call skipped: no phone number stored", { tripId: trip.tripId, alertKey });
    return { status: "skipped", providerCallId: null, reason: "no_phone" };
  }

  if (trip.contact.callConsent !== true) {
    logger.info("Voice call skipped: no call consent", { tripId: trip.tripId, alertKey });
    return { status: "skipped", providerCallId: null, reason: "no_consent" };
  }

  if (!shouldPlaceVoiceCall(change)) {
    logger.info("Voice call skipped: alert state does not require a call", {
      tripId: trip.tripId,
      alertKey,
      state: change.state,
    });
    return { status: "skipped", providerCallId: null, reason: "state_not_callable" };
  }

  if (!isPhoneAllowed(phone, stage, allowedNumbers)) {
    logger.info("Voice call skipped: phone number not on dev allow-list", {
      tripId: trip.tripId,
      alertKey,
      stage: stage ?? "dev",
    });
    return { status: "skipped", providerCallId: null, reason: "not_in_allow_list" };
  }

  if (!callProvider) {
    logger.info("Voice call skipped: call provider not configured", {
      tripId: trip.tripId,
      alertKey,
    });
    return { status: "skipped", providerCallId: null, reason: "no_provider" };
  }

  if (voiceCalls) {
    const priorCalls = await voiceCalls.listCallsForTrip(trip.tripId);
    const attempted = priorCalls.filter((record) => record.status !== "skipped");
    const sameAlert = attempted.find((record) => record.alertKey === alertKey);

    if (sameAlert) {
      const rang = hasAlreadyRang(sameAlert);
      logger.info("Voice call skipped: already attempted for alert", {
        tripId: trip.tripId,
        alertKey,
        priorStatus: sameAlert.status,
        alreadyRang: rang,
      });
      return {
        status: "skipped",
        providerCallId: null,
        reason: rang ? "already_rang" : "duplicate_alert",
      };
    }

    if (attempted.length >= MAX_CALLS_PER_TRIP) {
      logger.info("Voice call skipped: max calls per trip reached", {
        tripId: trip.tripId,
        alertKey,
        callsPlaced: attempted.length,
      });
      return { status: "skipped", providerCallId: null, reason: "max_calls_per_trip" };
    }
  }

  // A provider that can't speak the passenger's language calls in English rather than not at all.
  const language = trip.contact.language ?? "en";
  const spoken = callProvider.speaks?.(language) === false ? "en" : language;
  const callText = renderCallText(change, {
    ...trip,
    contact: { ...trip.contact, language: spoken },
  });
  return callProvider.placeCall({
    tripId: trip.tripId,
    toNumber: phone,
    alertKey,
    context: {
      ...callText,
      state: change.state,
      recommendedTrain: change.recommendedTrain ?? null,
    },
  });
}

function settledMessage(
  channel: "email" | "telegram",
  tripId: string,
  settled: PromiseSettledResult<MessageChannelResult>,
): MessageChannelResult {
  if (settled.status === "fulfilled") return settled.value;
  const reason = settled.reason instanceof Error ? settled.reason.message : String(settled.reason);
  logger.error("Alert channel failed during fan-out", { tripId, channel, reason });
  return { status: "failed", reason };
}

function settledCall(
  tripId: string,
  settled: PromiseSettledResult<PlaceCallResult>,
): PlaceCallResult {
  if (settled.status === "fulfilled") return settled.value;
  const reason = settled.reason instanceof Error ? settled.reason.message : String(settled.reason);
  logger.error("Voice call failed during fan-out", { tripId, reason });
  return { status: "failed", providerCallId: null, reason };
}

export async function fanOutAlerts(input: FanOutInput): Promise<FanOutResult> {
  const msg = renderMessage(input.change);

  const emailPromise = publishMessageChannel(
    "email",
    input.trip,
    msg.subject,
    msg.text,
    input.alerts,
  );
  const telegramPromise = publishMessageChannel(
    "telegram",
    input.trip,
    msg.subject,
    msg.text,
    input.alerts,
  );
  const callPromise = placeGuardedVoiceCall(input);

  const [emailSettled, telegramSettled, callSettled] = await Promise.allSettled([
    emailPromise,
    telegramPromise,
    callPromise,
  ]);

  return {
    email: settledMessage("email", input.trip.tripId, emailSettled),
    telegram: settledMessage("telegram", input.trip.tripId, telegramSettled),
    call: settledCall(input.trip.tripId, callSettled),
  };
}
