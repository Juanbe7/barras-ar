import { setTimeout as sleep } from "node:timers/promises";

const PACKAGE_SHOW = "https://datos.produccion.gob.ar/api/3/action/package_show?id=";

// identify the client instead of leaving fetch's default (node), which some WAFs flag as a bot
const USER_AGENT = "barras-ar-ingest/1.0 (+https://github.com/Juanbe7/barras-ar)";

// the portal sometimes blocks a request with no warning; back off and give it time to clear
const RETRY_DELAYS_MS = [60_000, 10 * 60_000];

/** The SEPA datasets on the open data portal (a CKAN site): supermarkets and wholesalers. */
export const SEPA_RETAIL_PACKAGE_URL = `${PACKAGE_SHOW}sepa-precios`;
export const SEPA_WHOLESALE_PACKAGE_URL = `${PACKAGE_SHOW}precios-claros-sepa-mayoristas`;

export interface DailyResource {
  name: string;
  url: string;
  size: number;
  lastModified: Date;
}

interface CkanResource {
  name?: string;
  url?: string;
  size?: number | string | null;
  last_modified?: string | null;
}

// the dataset has one ZIP per weekday (sepa_lunes.zip ... sepa_domingo.zip), replaced every week
const DAILY_ZIP = /\/sepa_(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\.zip$/;

/**
 * The daily ZIP published most recently, from the portal's `package_show` answer.
 * It goes by publication time and not by weekday name, so it needs no calendar logic.
 */
export function pickLatestDailyResource(packageShow: unknown): DailyResource {
  const answer = packageShow as { success?: boolean; result?: { resources?: CkanResource[] } } | null;
  if (!answer?.success || !Array.isArray(answer.result?.resources)) {
    throw new Error("Unexpected answer from the SEPA portal (package_show)");
  }
  const daily: DailyResource[] = [];
  for (const resource of answer.result.resources) {
    if (!resource.url || !DAILY_ZIP.test(resource.url) || !resource.last_modified) continue;
    // timestamps come without a zone; only their order and rough age matter here
    const lastModified = new Date(`${resource.last_modified}Z`);
    if (Number.isNaN(lastModified.getTime())) continue;
    daily.push({
      name: resource.name ?? resource.url,
      url: resource.url,
      size: Number(resource.size ?? 0),
      lastModified,
    });
  }
  const latest = daily.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())[0];
  if (!latest) throw new Error("The SEPA portal lists no daily ZIP");
  return latest;
}

/** True if the resource is older than `maxAgeDays`: the source stopped publishing. */
export function isStale(resource: DailyResource, now: Date, maxAgeDays: number): boolean {
  return now.getTime() - resource.lastModified.getTime() > maxAgeDays * 24 * 60 * 60 * 1000;
}

export async function fetchLatestDailyResource(packageUrl: string): Promise<DailyResource> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(packageUrl, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new Error(`The SEPA portal answered ${response.status}`);
      return pickLatestDailyResource(await response.json());
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
      const delay = RETRY_DELAYS_MS[attempt]!;
      console.error(`${(err as Error).message}; retrying in ${delay / 60_000} min`);
      await sleep(delay);
    }
  }
}
