export type AutomationMode = "allowlist" | "general";

export function parseGeneralCutoff(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(trimmed)) return null;
  const time = Date.parse(trimmed);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === trimmed.slice(0, 19)
    ? new Date(time).toISOString()
    : null;
}

export function isAutomationAuthorized(input: {
  mode: string | null | undefined;
  orderId: string;
  allowlist: string | null | undefined;
  cutoff: string | null | undefined;
  order?: { created_at?: string | null; paid_at?: string | null } | null;
}): boolean {
  const mode = input.mode?.trim() || "allowlist";
  if (mode === "allowlist") {
    return (input.allowlist ?? "").split(/[,\s]+/).some((id) => id.toLowerCase() === input.orderId.toLowerCase());
  }
  if (mode !== "general") return false;
  const cutoff = parseGeneralCutoff(input.cutoff);
  if (!cutoff || !input.order) return false;
  const created = Date.parse(input.order.created_at ?? "");
  const paid = Date.parse(input.order.paid_at ?? "");
  return Number.isFinite(created) && Number.isFinite(paid) && created >= Date.parse(cutoff) && paid >= Date.parse(cutoff);
}
