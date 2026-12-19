/**
 * Providers quote the number they failed to call ("Account not authorized to call +91…"). Error
 * text goes to logs and the call record's reason, so numbers are masked first.
 */
export function redactPhoneNumbers(text: string): string {
  return text.replace(/\+?\d[\d\s-]{7,}\d/g, "[number]");
}
