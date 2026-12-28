import type { CheckoutFormData } from "../types";
import { isValidEmail } from "./validation";

/** Not a "cart:" key: findCartInSession scans those as carts. */
const STORAGE_KEY = "checkout:details";

export const EMPTY_DETAILS: CheckoutFormData = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  deliveryDate: "",
  deliveryTime: "",
  deliveryAddress: "",
  specialRequests: "",
};

/** This tab only (sessionStorage), so a refresh keeps what was typed. */
export function loadDetails(): CheckoutFormData {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (!saved || typeof saved !== "object") return EMPTY_DETAILS;
    const out = { ...EMPTY_DETAILS };
    for (const key of Object.keys(out) as (keyof CheckoutFormData)[]) {
      if (typeof saved[key] === "string") out[key] = saved[key];
    }
    return out;
  } catch {
    return EMPTY_DETAILS;
  }
}

export function saveDetails(details: CheckoutFormData): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(details));
  } catch {
    /* storage full or blocked: the form still works, it just won't survive a refresh */
  }
}

export function clearDetails(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}

/**
 * Today where the kitchen is, as YYYY-MM-DD. toISOString() gives the UTC date,
 * which is still yesterday in the Philippines until 8am.
 */
export function todayInManila(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Mobile, landline or overseas. Loose on format, strict on it being a number.
 * Two numbers ("0917... / 0918...") are fine as long as each one is.
 */
function phoneError(value: string): string | null {
  const numbers = value.split(/[/,;]|\bor\b/i).filter((n) => n.trim());
  if (numbers.length === 0) return "Enter a phone number we can reach you on.";
  return numbers.map(singlePhoneError).find(Boolean) ?? null;
}

function singlePhoneError(value: string): string | null {
  const digits = value
    // An office extension: "loc 101", "ext. 5".
    .replace(/\s*(?:local|loc|ext)\.?\s*\d+\s*$/i, "")
    // Spacing, any kind of dash, and the invisible marks that ride along when
    // a number is pasted from a contacts app.
    .replace(/[\s().\p{Cf}\p{Pd}]/gu, "");
  if (!/^\+?\d+$/.test(digits)) return "Use numbers only, like 0917 123 4567.";
  if (/^09/.test(digits) && digits.length !== 11)
    return "Mobile numbers have 11 digits, like 0917 123 4567.";
  if (/^\+?639/.test(digits) && digits.replace("+", "").length !== 12)
    return "Check the number: +63 is followed by 10 digits.";
  const count = digits.replace("+", "").length;
  if (count < 7 || count > 15) return "Check the number: it looks too short or too long.";
  return null;
}

/** The message to show under a field, or null when it's fine. */
export function detailError(
  field: keyof CheckoutFormData,
  details: CheckoutFormData,
): string | null {
  const value = details[field].trim();
  switch (field) {
    case "firstName":
      return value ? null : "Enter your first name.";
    case "lastName":
      return value ? null : "Enter your last name.";
    case "email":
      if (!value) return "Enter your email so we can send your order details.";
      return isValidEmail(value) ? null : "Enter a full email address, like name@example.com.";
    case "phone":
      return phoneError(value);
    case "deliveryDate":
      if (!value) return "Choose a delivery date.";
      return value >= todayInManila() ? null : "Choose today or a later date.";
    case "deliveryAddress":
      return value ? null : "Enter the address we're delivering to.";
    default:
      return null;
  }
}
