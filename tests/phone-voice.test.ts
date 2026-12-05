import { afterEach, describe, expect, it, vi } from "vitest";
import { maskPhone, normalizePhone } from "@/lib/phone";
import { computeTwilioSignature, isValidTwilioSignature } from "@/lib/twilio";
import { callPhrasesFor, doseCallTwiml, doseResponseTwiml } from "@/lib/voice";

afterEach(() => vi.unstubAllEnvs());

describe("normalizePhone", () => {
  it.each([
    ["98765 43210", "+919876543210"],
    ["098765-43210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    ["0044 7700 900123", "+447700900123"],
    ["+1 (415) 555-2671", "+14155552671"],
  ])("normalises %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(["", "12345", "abcdefghij", "1234567", "+0123456789"])("rejects %s", (input) => {
    expect(normalizePhone(input)).toBeNull();
  });

  it("masks numbers for display", () => {
    expect(maskPhone("+919876543210")).toBe("+91 ••••• •3210");
  });
});

describe("Twilio webhook signatures", () => {
  const url = "https://care.example/api/voice/dose?t=abc";
  const params = { CallSid: "CA123", Digits: "1", From: "+15005550006" };

  it("accepts a correctly signed request and rejects tampering", () => {
    const sig = computeTwilioSignature("secret-token", url, params);
    expect(isValidTwilioSignature("secret-token", url, params, sig)).toBe(true);
    expect(isValidTwilioSignature("secret-token", url, { ...params, Digits: "2" }, sig)).toBe(false);
    expect(isValidTwilioSignature("secret-token", `${url}x`, params, sig)).toBe(false);
    expect(isValidTwilioSignature("other-token", url, params, sig)).toBe(false);
    expect(isValidTwilioSignature("secret-token", url, params, null)).toBe(false);
  });

  it("signs parameters in sorted order regardless of input order", () => {
    const a = computeTwilioSignature("t", url, { b: "2", a: "1" });
    const b = computeTwilioSignature("t", url, { a: "1", b: "2" });
    expect(a).toBe(b);
  });
});

describe("voice call scripts", () => {
  it("reads the reminder in Telugu with an Indian voice and waits for a key press", () => {
    const xml = doseCallTwiml({ elderName: "Amma", medicationName: "Metformin 500mg", dosage: "1 tablet", language: "te" }, "https://x.test/api/voice/dose?t=a&b=c");
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?><Response>')).toBe(true);
    expect(xml).toContain('language="te-IN" voice="Google.te-IN-Standard-A"');
    expect(xml).toContain("Metformin 500mg");
    expect(xml).toContain('<Gather numDigits="1" timeout="8" action="https://x.test/api/voice/dose?t=a&amp;b=c" method="POST">');
    expect(xml.match(/<Gather/g)).toHaveLength(2); // asks twice before giving up
    expect(xml).toContain(callPhrasesFor("te").phrases.noAnswer);
  });

  it("escapes names so they can't break the XML", () => {
    const xml = doseCallTwiml({ elderName: `<Hangup/>&"'`, medicationName: "A", dosage: "", language: "en" }, "https://x.test/");
    expect(xml).not.toContain("<Hangup/>");
    expect(xml).toContain("&lt;Hangup/&gt;&amp;&quot;&apos;");
  });

  it("falls back to English words with an Indian English voice for other languages", () => {
    expect(callPhrasesFor("ta").language).toBe("en");
    expect(doseResponseTwiml("ta", "taken")).toContain('language="en-IN"');
  });

  it("thanks, retries or ends the call depending on the key pressed", () => {
    expect(doseResponseTwiml("hi", "taken")).toContain(callPhrasesFor("hi").phrases.thanks);
    expect(doseResponseTwiml("en", "unknown", "https://x.test/r")).toContain('action="https://x.test/r"');
    expect(doseResponseTwiml("en", "expired")).toContain("already been taken care of");
  });
});
