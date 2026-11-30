import type { CompanyRef } from "../auth/types.js";
import type { NetworkHq } from "./types.js";

// Company lookup for network report tools — always against the HQ's cached company
// list (GET /v1/network, see headship.ts), never against report rows (trap T2 in
// sdd-workflow/research/network_surface_ux.md: report rows only hold companies with data).

export const HQ_ROW_LABEL = "HQ — your own company";

export function foldName(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

export type CompanyResolution = { ok: true; company: CompanyRef } | { ok: false; error: string };

function list(cs: readonly CompanyRef[]): string {
  return cs.map((c) => `${c.id} (${c.name})`).join(", ");
}

/**
 * Resolves the company a drilldown is about: by id, or by (part of a) name. Exact
 * (accent- and case-insensitive) name match wins over a partial one; several partial
 * matches → directive error listing them, so the model asks the user.
 */
export function resolveUnitCompany(
  hq: Pick<NetworkHq, "companies">,
  input: { unit_company_id?: number; unit_name?: string },
): CompanyResolution {
  const companies = hq.companies;
  if (input.unit_company_id !== undefined) {
    const c = companies.find((x) => x.id === input.unit_company_id);
    if (c) return { ok: true, company: c };
    return {
      ok: false,
      error:
        `Company ${input.unit_company_id} is not in this network. Companies: ${list(companies)}. ` +
        "Use one of these ids, or network_find_units with a name.",
    };
  }
  const q = input.unit_name !== undefined ? foldName(input.unit_name) : "";
  if (q === "") {
    return { ok: false, error: "Say which company: pass unit_company_id or unit_name (find them with network_find_units)." };
  }
  const exact = companies.filter((c) => foldName(c.name) === q);
  if (exact.length === 1) return { ok: true, company: exact[0] };
  const partial = exact.length > 1 ? exact : companies.filter((c) => foldName(c.name).includes(q));
  if (partial.length === 1) return { ok: true, company: partial[0] };
  if (partial.length === 0) {
    return {
      ok: false,
      error: `No company in this network matches "${input.unit_name}". Companies: ${list(companies)}.`,
    };
  }
  return {
    ok: false,
    error:
      `"${input.unit_name}" matches several companies: ${list(partial)}. Ask the user which one, ` +
      "then pass its unit_company_id.",
  };
}

/** Display name for a company id: the cached name, else the report's, else "company N". */
export function companyName(hq: Pick<NetworkHq, "companies">, id: number, fallback?: unknown): string {
  const c = hq.companies.find((x) => x.id === id);
  if (c) return c.name;
  return typeof fallback === "string" && fallback.trim() !== "" ? fallback.trim() : `company ${id}`;
}

export function toCompanyId(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return null;
}
