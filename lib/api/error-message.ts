type ErrorWithDetails = {
  message?: unknown;
  error?: unknown;
  details?: unknown;
  hint?: unknown;
};

export function readableApiError(value: unknown, fallback = "Unable to send invitation"): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (!value || typeof value !== "object") return fallback;

  const error = value as ErrorWithDetails;
  for (const candidate of [error.message, error.error, error.details, error.hint]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }

  for (const candidate of [error.message, error.error, error.details, error.hint]) {
    if (candidate && typeof candidate === "object") {
      const nested = readableApiError(candidate, "");
      if (nested) return nested;
    }
  }

  return fallback;
}
