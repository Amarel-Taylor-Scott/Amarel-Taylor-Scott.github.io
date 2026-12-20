/**
 * Universal first-touch attribution capture & hidden-field binder (zero PII).
 * Parameterized via injected config object (no hardcoded expiry/keys).
 */
export function createAttributionCapture(config) {
  const storageKey = config.storageKey;
  const unknownBucket = config.unknownBucket;
  const ttlMs = config.ttlMs;
  const validCodes = new Set(config.validCodes || []);

  function readPersisted(storage, nowMs) {
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.capturedAtMs !== "number") return null;
      if (nowMs - parsed.capturedAtMs > ttlMs) return null;
      return parsed;
    } catch (_err) {
      return null;
    }
  }

  function extractFromUrl(urlString, nowMs) {
    const u = new URL(urlString);
    const p = u.searchParams;
    const rawCode = (p.get(config.refParamName) || "").trim();
    const utmSource = (p.get("utm_source") || "").trim();
    const utmMedium = (p.get("utm_medium") || "").trim();
    const utmCampaign = (p.get("utm_campaign") || "").trim();
    const utmContent = (p.get("utm_content") || "").trim();
    const utmTerm = (p.get("utm_term") || "").trim();
    const hasSignal = Boolean(rawCode || utmSource || utmMedium || utmCampaign || utmContent || utmTerm);
    if (!hasSignal) return null;
    const sourceCode = rawCode && (validCodes.size === 0 || validCodes.has(rawCode))
      ? rawCode
      : unknownBucket;
    return {
      sourceCode,
      rawRefPresent: Boolean(rawCode),
      hasAttributionSignal: true,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
      landingPath: u.pathname,
      capturedAtMs: nowMs,
      capturedAtIso: new Date(nowMs).toISOString(),
    };
  }

  function isAttributed(record) {
    if (!record) return false;
    return Boolean(
      record.hasAttributionSignal ||
        record.rawRefPresent ||
        record.utmSource ||
        record.utmMedium ||
        record.utmCampaign ||
        record.utmContent ||
        record.utmTerm ||
        (record.sourceCode && record.sourceCode !== unknownBucket)
    );
  }

  function captureFirstTouch(urlString, storage, nowMs) {
    const existing = readPersisted(storage, nowMs);
    const candidate = extractFromUrl(urlString, nowMs);
    if (existing && (isAttributed(existing) || !candidate)) {
      return existing;
    }
    const fresh = candidate || {
      sourceCode: unknownBucket,
      rawRefPresent: false,
      hasAttributionSignal: false,
      utmSource: "",
      utmMedium: "",
      utmCampaign: "",
      utmContent: "",
      utmTerm: "",
      landingPath: new URL(urlString).pathname,
      capturedAtMs: nowMs,
      capturedAtIso: new Date(nowMs).toISOString(),
    };
    storage.setItem(storageKey, JSON.stringify(fresh));
    return fresh;
  }

  function toHiddenFormPayload(record) {
    return {
      source_code: record.sourceCode || unknownBucket,
      raw_ref_present: record.rawRefPresent ? "true" : "false",
      utm_source: record.utmSource || "",
      utm_medium: record.utmMedium || "",
      utm_campaign: record.utmCampaign || "",
      utm_content: record.utmContent || "",
      utm_term: record.utmTerm || "",
      landing_path: record.landingPath || "",
      first_touch_iso: record.capturedAtIso || "",
    };
  }

  function bindHiddenFormInputs(formEl, record, docRef) {
    const payload = toHiddenFormPayload(record);
    const d = docRef || (formEl && formEl.ownerDocument);
    if (!formEl || !d || typeof d.createElement !== "function") return payload;
    for (const [name, value] of Object.entries(payload)) {
      let input = formEl.querySelector(`input[name="${name}"]`);
      if (!input) {
        input = d.createElement("input");
        input.type = "hidden";
        input.name = name;
        formEl.appendChild(input);
      }
      input.value = String(value);
    }
    return payload;
  }

  return { captureFirstTouch, readPersisted, toHiddenFormPayload, bindHiddenFormInputs };
}
