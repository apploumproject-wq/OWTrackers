const encoder = new TextEncoder();

export function isValidDataMutationOperationId(value: unknown): value is string {
  return typeof value === "string" &&
    value.length >= 16 && value.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(value);
}

/** Stable JSON encoding: object key order is ignored, array order is preserved. */
export function canonicalMutationJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("INVALID_MUTATION_JSON_VALUE");
    return encoded;
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalMutationJson(item)).join(",") + "]";
  }
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  return "{" + keys.map((key) =>
    JSON.stringify(key) + ":" + canonicalMutationJson(object[key])
  ).join(",") + "}";
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function digestDataMutationRequest(operations: readonly unknown[]): Promise<string> {
  const canonical = canonicalMutationJson(operations);
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(canonical))));
}


/** Stable, salted PBKDF2 fingerprint for sensitive values in idempotency digests. */
export async function saltedMutationFingerprint(value: string, saltSeed: string): Promise<string> {
  if (saltSeed.length < 16) throw new Error("INVALID_MUTATION_FINGERPRINT_SALT");
  const salt = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(saltSeed))).slice(0, 16);
  const material = await crypto.subtle.importKey("raw", encoder.encode(value), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" },
    material,
    256,
  );
  return toHex(new Uint8Array(bits));
}
